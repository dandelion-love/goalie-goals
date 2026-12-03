// A private draft of a return decision. This store does not approve content or authorize
// training: a caller must still validate each exact session, the parent decision and the
// completed steps before connecting it to an entry gate.
import { randomUUID } from 'node:crypto';
import { asObject, type FsDb, type FsSnap, type FsTx } from './firestoreDb.js';
import { bumpEvidenceRevision, evidenceRevisionRef, readEvidenceRevision } from './evidenceRevision.js';
import { PAIN_COLLECTION, PAIN_DOC, readPainReport, painData, type PainReport } from './pain.js';
import type { Role } from './roles.js';
import { APPROVALS_COLLECTION, readRequest } from './approvals.js';
import { ReturnActivation } from './returnActivation.js';
import { reportSetKey } from './returnReportKey.js';
import { GENERATION_COLLECTION, GENERATION_DOC } from './generation.js';
export { reportSetKey } from './returnReportKey.js';

export type ReturnStage = { kind: 'technique' | 'part-volume' | 'plan'; itemId: string; itemVersion: string };
export type ReturnDraftInput = {
  restDays: number;
  professionalSeen: boolean;
  keeperView: string;
  stages: [ReturnStage, ReturnStage, ReturnStage];
};
export type ReturnDraft = ReturnDraftInput & { id: string; painFingerprint: string; createdAt: string; decisions: { approved: boolean; evidenceId: string | null; approvalIds?: string[] }[] };

function fingerprint(snap: FsSnap): string | null {
  if (!snap.exists) return null;
  const list = asObject(snap.data())?.reports;
  if (!Array.isArray(list) || !list.length) return null;
  const reports = list.map(readPainReport);
  if (reports.some((r) => !r || !r.clearedAt)) return null;
  const entries = reports.map((r) => [r!.id, r!.clearedAt!.toISOString()] as const);
  if (new Set(entries.map(([id]) => id)).size !== entries.length) return null;
  return JSON.stringify(entries.sort(([a], [b]) => a.localeCompare(b)));
}

function valid(input: ReturnDraftInput): boolean {
  if (!Number.isSafeInteger(input.restDays) || input.restDays < 0 || typeof input.professionalSeen !== 'boolean' || typeof input.keeperView !== 'string' || !input.keeperView.trim() || input.keeperView.length > 500 || !Array.isArray(input.stages) || input.stages.length !== 3) return false;
  return input.stages.every((stage, i) => stage && stage.kind === ['technique', 'part-volume', 'plan'][i] && typeof stage.itemId === 'string' && stage.itemId.length <= 200 && typeof stage.itemVersion === 'string' && stage.itemVersion.length <= 200 && (!!stage.itemId === !!stage.itemVersion));
}

export class FirestoreReturnDraftStore {
  constructor(private readonly db: FsDb) {}

  /** Any persisted draft, even malformed or stale, must not be silently bypassed. */
  async exists(): Promise<boolean> {
    return (await this.db.collection('returnDraft').doc('household').get()).exists;
  }

  private async matchesGeneration(tx: FsTx, expected?: number): Promise<boolean> {
    if (expected === undefined) return true;
    const snap = await tx.get(this.db.collection(GENERATION_COLLECTION).doc(GENERATION_DOC));
    const value = snap.exists ? asObject(snap.data())?.value : 0;
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value === expected;
  }

  /** Legacy clearance is allowed only before any instance activates staged return. */
  async clearLegacyIfInactive(at: Date, on: string): Promise<PainReport[]> {
    const pain = this.db.collection(PAIN_COLLECTION).doc(PAIN_DOC);
    const draft = this.db.collection('returnDraft').doc('household');
    const activation = new ReturnActivation(this.db);
    return this.db.runTransaction(async (tx) => {
      if (await activation.isActiveIn(tx) || (await tx.get(draft)).exists) return [];
      const snap = await tx.get(pain);
      const raw = asObject(snap.data())?.reports;
      if (!Array.isArray(raw)) return [];
      const parsed = raw.map(readPainReport);
      if (parsed.some((r) => !r)) return [];
      const reports = parsed as PainReport[];
      const cleared = reports.filter((r) => !r.clearedAt).map((r) => ({ ...r, clearedAt: new Date(at), clearedOn: on }));
      if (!cleared.length) return [];
      const revision = evidenceRevisionRef(this.db);
      await readEvidenceRevision(tx, revision);
      tx.set(pain, { reports: reports.map((r) => painData(r.clearedAt ? r : { ...r, clearedAt: new Date(at), clearedOn: on })) });
      bumpEvidenceRevision(tx, revision);
      return cleared;
    });
  }

  async deleteAll(): Promise<void> {
    await this.db.collection('returnDraft').doc('household').delete();
  }

  /** Clear the currently open reports and persist the parent's details as one transaction. */
  async clearAndSave(role: Role, input: ReturnDraftInput, at: Date, on: string, expectedReportKey: string, expectedOpenIds: string[], expectedGeneration?: number): Promise<PainReport[]> {
    if (role !== 'parent' || !valid(input) || !/^[a-f0-9]{64}$/.test(expectedReportKey) || !Array.isArray(expectedOpenIds) || !expectedOpenIds.every((id) => typeof id === 'string') || new Set(expectedOpenIds).size !== expectedOpenIds.length) return [];
    const pain = this.db.collection(PAIN_COLLECTION).doc(PAIN_DOC);
    const ref = this.db.collection('returnDraft').doc('household');
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(pain);
      if (reportSetKey(snap) !== expectedReportKey || !await this.matchesGeneration(tx, expectedGeneration)) return [];
      const raw = asObject(snap.data())?.reports;
      if (!Array.isArray(raw)) return [];
      const parsed = raw.map(readPainReport);
      if (!parsed.length || parsed.some((r) => !r)) return [];
      const reports = parsed as PainReport[];
      if (JSON.stringify(reports.filter((r) => !r.clearedAt).map((r) => r.id).sort()) !== JSON.stringify([...expectedOpenIds].sort())) return [];
      const cleared = reports.filter((r) => !r.clearedAt).map((r) => ({ ...r, clearedAt: new Date(at), clearedOn: on }));
      if (!cleared.length) return [];
      const next = reports.map((r) => r.clearedAt ? r : { ...r, clearedAt: new Date(at), clearedOn: on });
      const nextData = { reports: next.map(painData) };
      const painFingerprint = fingerprint({ exists: true, data: () => nextData, get: (key: string) => (nextData as Record<string, unknown>)[key] });
      if (!painFingerprint) return [];
      const revision = evidenceRevisionRef(this.db);
      await readEvidenceRevision(tx, revision);
      const draft: ReturnDraft = { ...input, stages: structuredClone(input.stages), id: randomUUID(), painFingerprint, createdAt: at.toISOString(), decisions: input.stages.map(() => ({ approved: false, evidenceId: null })) };
      tx.set(pain, nextData);
      tx.set(ref, draft);
      bumpEvidenceRevision(tx, revision);
      return cleared;
    });
  }

  /** Must be called in the same transaction that creates the session instance. */
  async admit(tx: FsTx, itemId: string, itemVersion: string): Promise<{ allowed: boolean; draftId?: string; stage?: number; completed?: boolean }> {
    const pain = await tx.get(this.db.collection(PAIN_COLLECTION).doc(PAIN_DOC));
    if (!pain.exists) return { allowed: true };
    const raw = asObject(pain.data())?.reports;
    if (!Array.isArray(raw)) return { allowed: false };
    if (raw.length === 0) return { allowed: true };
    const observed = fingerprint(pain);
    const data = asObject((await tx.get(this.db.collection('returnDraft').doc('household'))).data());
    if (!observed || !data || data.painFingerprint !== observed || !validDraft(data)) return { allowed: false };
    const draft = data as unknown as ReturnDraft;
    const index = draft.decisions.findIndex((d, i) => d.approved && (i === 2 || !d.evidenceId));
    if (index < 0 || (index !== 2 && (draft.stages[index].itemId !== itemId || draft.stages[index].itemVersion !== itemVersion))) return { allowed: false };
    const ids = draft.decisions[index].approvalIds;
    if (!ids?.length) return { allowed: false };
    for (const id of ids) {
      const request = readRequest(id, (await tx.get(this.db.collection(APPROVALS_COLLECTION).doc(id))).data());
      if (!request || request.state !== 'approved') return { allowed: false };
    }
    // The final exact decision completes the return; ordinary sessions retain their own
    // separate approval checks and are no longer tagged as return-stage instances.
    if (index === 2) return { allowed: true, completed: true };
    return { allowed: true, draftId: draft.id, stage: index };
  }

  // The role check is repeated here so a future route cannot accidentally save as keeper.
  async save(role: Role, input: ReturnDraftInput, expectedReportKey?: string, expectedGeneration?: number): Promise<ReturnDraft | null> {
    if (role !== 'parent' || !valid(input)) return null;
    const pain = this.db.collection(PAIN_COLLECTION).doc(PAIN_DOC);
    const draft = this.db.collection('returnDraft').doc('household');
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(pain);
      if ((expectedReportKey !== undefined && reportSetKey(snap) !== expectedReportKey) || !await this.matchesGeneration(tx, expectedGeneration)) return null;
      const painFingerprint = fingerprint(snap);
      if (!painFingerprint) return null;
      const revision = evidenceRevisionRef(this.db);
      await readEvidenceRevision(tx, revision);
      const value: ReturnDraft = { restDays: input.restDays, professionalSeen: input.professionalSeen, keeperView: input.keeperView, stages: input.stages.map((s) => ({ kind: s.kind, itemId: s.itemId, itemVersion: s.itemVersion })) as ReturnDraftInput['stages'], id: randomUUID(), painFingerprint, createdAt: new Date().toISOString(), decisions: input.stages.map(() => ({ approved: false, evidenceId: null })) };
      tx.set(draft, value);
      bumpEvidenceRevision(tx, revision);
      return value;
    });
  }

  // Read both records in one transaction. Any new report, clear, or malformed report
  // invalidates the draft. It remains a draft even when this returns it.
  async current(): Promise<ReturnDraft | null> {
    const pain = this.db.collection(PAIN_COLLECTION).doc(PAIN_DOC);
    const draft = this.db.collection('returnDraft').doc('household');
    return this.db.runTransaction(async (tx) => {
      const observed = fingerprint(await tx.get(pain));
      const data = asObject((await tx.get(draft)).data());
      if (!observed || !data || data.painFingerprint !== observed || !validDraft(data)) return null;
      return structuredClone(data) as ReturnDraft;
    });
  }

  // Callbacks must verify the exact reviewed content or bound completion using reads in this
  // transaction. No caller is wired yet: these transitions alone never authorize training.
  async decide(role: Role, draftId: string, index: number, verify: (tx: FsTx, stage: ReturnStage) => Promise<boolean>, approvalIds: string[] = []): Promise<boolean> {
    if (role !== 'parent' || !Number.isInteger(index) || index < 0 || index > 2) return false;
    return this.change(draftId, async (tx, draft) => {
      if (draft.decisions[index].approved || (index > 0 && !draft.decisions[index - 1].evidenceId)) return false;
      if (!await verify(tx, draft.stages[index])) return false;
      draft.decisions[index].approved = true;
      if (approvalIds.length) draft.decisions[index].approvalIds = [...approvalIds];
      return true;
    });
  }

  async selectAndDecide(role: Role, draftId: string, index: number, choice: ReturnStage, verify: (tx: FsTx, stage: ReturnStage) => Promise<boolean>, approvalIds: string[], expectedGeneration?: number): Promise<boolean> {
    if (role !== 'parent' || !Number.isInteger(index) || index < 0 || index > 2 || choice.kind !== ['technique', 'part-volume', 'plan'][index] || !choice.itemId || !choice.itemVersion || !approvalIds.length) return false;
    return this.change(draftId, async (tx, draft) => {
      if (draft.decisions[index].approved || (index > 0 && !draft.decisions[index - 1].evidenceId)) return false;
      if (!await verify(tx, choice)) return false;
      draft.stages[index] = { ...choice };
      draft.decisions[index].approved = true;
      draft.decisions[index].approvalIds = [...approvalIds];
      return true;
    }, expectedGeneration);
  }

  async complete(role: Role, draftId: string, index: number, evidenceId: string, verify: (tx: FsTx, stage: ReturnStage, evidenceId: string) => Promise<boolean>): Promise<boolean> {
    if (role !== 'keeper' || !Number.isInteger(index) || index < 0 || index > 1 || !/^[A-Za-z0-9-]{8,64}$/.test(evidenceId)) return false;
    return this.change(draftId, async (tx, draft) => {
      if (!draft.decisions[index].approved || draft.decisions[index].evidenceId) return false;
      if (!await verify(tx, draft.stages[index], evidenceId)) return false;
      draft.decisions[index].evidenceId = evidenceId;
      return true;
    });
  }

  private async change(id: string, apply: (tx: FsTx, draft: ReturnDraft) => Promise<boolean>, expectedGeneration?: number): Promise<boolean> {
    const pain = this.db.collection(PAIN_COLLECTION).doc(PAIN_DOC);
    const ref = this.db.collection('returnDraft').doc('household');
    return this.db.runTransaction(async (tx) => {
      const observed = fingerprint(await tx.get(pain));
      const data = asObject((await tx.get(ref)).data());
      if (!observed || !data || data.painFingerprint !== observed || !validDraft(data) || data.id !== id || !await this.matchesGeneration(tx, expectedGeneration)) return false;
      const revision = evidenceRevisionRef(this.db);
      await readEvidenceRevision(tx, revision);
      const draft = structuredClone(data) as ReturnDraft;
      if (!await apply(tx, draft)) return false;
      tx.set(ref, draft);
      bumpEvidenceRevision(tx, revision);
      return true;
    });
  }
}

function validDraft(data: Record<string, unknown>): boolean {
  if (typeof data.id !== 'string' || typeof data.createdAt !== 'string' || !valid(data as unknown as ReturnDraftInput) || !Array.isArray(data.decisions) || data.decisions.length !== 3) return false;
  if (!data.decisions.every((value) => {
    const d = asObject(value);
    return !!d && typeof d.approved === 'boolean' && (d.evidenceId === null || (typeof d.evidenceId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(d.evidenceId) && d.approved)) && (d.approvalIds === undefined || (Array.isArray(d.approvalIds) && d.approvalIds.every((id) => typeof id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(id))));
  })) return false;
  const decisions = data.decisions as { approved: boolean; evidenceId: string | null }[];
  const stages = data.stages as ReturnStage[];
  return decisions.every((decision, i) => !decision.approved || (!!stages[i].itemId && !!stages[i].itemVersion)) && !decisions[2].evidenceId && (!decisions[1].approved || !!decisions[0].evidenceId) && (!decisions[2].approved || !!decisions[1].evidenceId) && (!decisions[0].evidenceId || decisions[0].evidenceId !== decisions[1].evidenceId);
}

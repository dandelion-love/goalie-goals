import { randomUUID } from 'node:crypto';
import { asObject, prepareOrderedCreate, type FsDb, type FsSnap, type FsTx } from './firestoreDb.js';
import { AUDIT_COLLECTION } from './approvals.js';
import { HISTORY_COLLECTION, INSTANCE_COLLECTION, readInstance, readRecord, type HistoryRecord, type SessionInstance } from './history.js';
import { PAIN_COLLECTION, PAIN_DOC, readPainReport } from './pain.js';
import { reportSetKey } from './returnDraft.js';
import type { Role } from './roles.js';
import { GENERATION_COLLECTION, GENERATION_DOC } from './generation.js';

function generation(snap: FsSnap): number | null {
  if (!snap.exists) return 0;
  const value = asObject(snap.data())?.value;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Evidence must prove a completed, bound, online session after clearance and before activation. */
function qualifies(pain: FsSnap, marker: FsSnap, generationSnap: FsSnap, record: HistoryRecord | null, instance: SessionInstance | null): boolean {
  const raw = asObject(pain.data())?.reports;
  const markerData = asObject(marker.data()), activatedAt = markerData?.activatedAt;
  if (!Array.isArray(raw) || !raw.length || typeof activatedAt !== 'string' || !markerData || generation(generationSnap) === null || markerData.preActivationGeneration !== generation(generationSnap) || typeof markerData.preActivationReportKey !== 'string' || markerData.preActivationReportKey !== reportSetKey(pain)) return false;
  const activation = Date.parse(activatedAt), reports = raw.map(readPainReport);
  if (!Number.isFinite(activation) || reports.some((r) => !r || !r.clearedAt || r.clearedAt.getTime() >= activation)) return false;
  const clearedAt = Math.max(...reports.map((r) => r!.clearedAt!.getTime()));
  if (!record || !instance || record.outcome !== 'done' || !record.instanceId || instance.id !== record.instanceId || instance.recordId !== record.id || instance.late !== false || !instance.startedAt) return false;
  const startedAt = Date.parse(instance.startedAt);
  return Number.isFinite(startedAt) && startedAt > clearedAt && startedAt < activation && record.at.getTime() >= startedAt && record.at.getTime() < activation &&
    instance.itemId === record.itemId && instance.itemVersion === record.itemVersion && instance.plannedDate === record.date &&
    record.cards.length > 0 && record.cards.some((card) => card.setsDone > 0) &&
    JSON.stringify(instance.cards) === JSON.stringify(record.cards.map(({ cardId, itemVersion }) => ({ cardId, itemVersion })));
}

export class ReturnContinuation {
  constructor(private readonly db: FsDb) {}
  private pain() { return this.db.collection(PAIN_COLLECTION).doc(PAIN_DOC); }
  private marker() { return this.db.collection('returnActivation').doc('household'); }
  private draft() { return this.db.collection('returnDraft').doc('household'); }
  private confirmation() { return this.db.collection('returnContinuation').doc('household'); }
  private generation() { return this.db.collection(GENERATION_COLLECTION).doc(GENERATION_DOC); }

  async deleteAll(): Promise<void> { await this.confirmation().delete(); }

  /** No record is credited automatically: this only offers an evidence-backed parent choice. */
  async eligible(): Promise<{ reportKey: string; evidenceId: string; date: string } | null> {
    const [pain, marker, draft, generationSnap] = await Promise.all([this.pain().get(), this.marker().get(), this.draft().get(), this.generation().get()]);
    const reportKey = reportSetKey(pain);
    if (!reportKey || draft.exists) return null;
    const history = await this.db.collection(HISTORY_COLLECTION).get();
    for (const doc of history.docs) {
      const record = readRecord(doc.id, doc.data());
      if (!record?.instanceId) continue;
      const instance = readInstance(record.instanceId, (await this.db.collection(INSTANCE_COLLECTION).doc(record.instanceId).get()).data());
      if (qualifies(pain, marker, generationSnap, record, instance)) return { reportKey, evidenceId: record.id, date: record.date };
    }
    return null;
  }

  async confirmedIn(tx: FsTx): Promise<boolean> {
    const [pain, draft, confirmation, generationSnap] = await Promise.all([tx.get(this.pain()), tx.get(this.draft()), tx.get(this.confirmation()), tx.get(this.generation())]);
    const reportKey = reportSetKey(pain), data = asObject(confirmation.data());
    const currentGeneration = generation(generationSnap);
    return !draft.exists && !!reportKey && !!data && currentGeneration !== null && data.generation === currentGeneration && data.reportKey === reportKey && data.role === 'parent' && typeof data.evidenceId === 'string';
  }

  async confirmed(): Promise<boolean> { return this.db.runTransaction((tx) => this.confirmedIn(tx)); }

  async confirm(role: Role, account: string, reportKey: string, evidenceId: string, expectedGeneration: number): Promise<boolean> {
    if (role !== 'parent' || !/^[a-f0-9]{64}$/.test(reportKey) || !/^[A-Za-z0-9-]{8,64}$/.test(evidenceId)) return false;
    return this.db.runTransaction(async (tx) => {
      const [pain, marker, draft, recordSnap, existing, generationSnap] = await Promise.all([tx.get(this.pain()), tx.get(this.marker()), tx.get(this.draft()), tx.get(this.db.collection(HISTORY_COLLECTION).doc(evidenceId)), tx.get(this.confirmation()), tx.get(this.generation())]);
      if (draft.exists || generation(generationSnap) !== expectedGeneration || reportSetKey(pain) !== reportKey) return false;
      const prior = asObject(existing.data());
      if (prior?.reportKey === reportKey && prior.evidenceId === evidenceId && prior.role === 'parent' && prior.generation === expectedGeneration) return true;
      const record = readRecord(evidenceId, recordSnap.data());
      if (!record?.instanceId) return false;
      const instance = readInstance(record.instanceId, (await tx.get(this.db.collection(INSTANCE_COLLECTION).doc(record.instanceId))).data());
      if (!qualifies(pain, marker, generationSnap, record, instance)) return false;
      const at = new Date();
      const audit = await prepareOrderedCreate(tx, this.db, AUDIT_COLLECTION, randomUUID(), { at, action: 'approved', actorRole: 'parent', actor: account, requestId: evidenceId, kind: 'pause', itemId: 'return-continuation', itemVersion: '', title: 'continued training', reason: null });
      if (!audit) return false;
      tx.set(this.confirmation(), { reportKey, evidenceId, role: 'parent', generation: expectedGeneration, confirmedAt: at.toISOString() });
      audit();
      return true;
    });
  }
}

// Synthetic-catalog integration is an injectable test seam. No synthetic catalog is accepted
// in production, and without a reviewed catalog no return stage is offered.
import type { FastifyInstance } from 'fastify';
import { APPROVALS_COLLECTION, readRequest, type ApprovalService } from './approvals.js';
import { asObject, type FsDb } from './firestoreDb.js';
import { HISTORY_COLLECTION, INSTANCE_COLLECTION, readRecord } from './history.js';
import { FirestoreReturnDraftStore, reportSetKey, type ReturnStage } from './returnDraft.js';
import type { RoleStore } from './roles.js';
import type { ClientSession, SessionTemplate, TrainingService } from './training.js';
import { PAIN_COLLECTION, PAIN_DOC, readPainReport, type PainService } from './pain.js';
import { DATE_RE, utcDate } from './training.js';
import { ReturnActivation } from './returnActivation.js';
import { ReturnContinuation } from './returnContinuation.js';
import type { ResetPainGate } from './householdReset.js';
import { GENERATION_HEADER, requestGeneration } from './generation.js';

export type SyntheticReturnCatalog = [SessionTemplate[], SessionTemplate[], SessionTemplate[]];
const kinds = ['technique', 'part-volume', 'plan'] as const;

export class ReturnFlow {
  private readonly drafts: FirestoreReturnDraftStore;
  private readonly continuation: ReturnContinuation;
  constructor(private readonly db: FsDb, private readonly training: TrainingService, private readonly approvals: ApprovalService, private readonly pain: PainService, private readonly catalog: SyntheticReturnCatalog, private readonly eligible: (index: number, template: SessionTemplate) => boolean = () => true, private readonly enabled = true) {
    this.drafts = new FirestoreReturnDraftStore(db);
    this.continuation = new ReturnContinuation(db);
  }
  async status() {
    const pain = await this.db.collection(PAIN_COLLECTION).doc(PAIN_DOC).get();
    if (!pain.exists) return { state: 'none', draft: null, stage: null, session: null };
    const reports = asObject(pain.data())?.reports;
    if (!Array.isArray(reports)) return { state: 'hold', draft: null, stage: null, session: null };
    if (!reports.length) return { state: 'none', draft: null, stage: null, session: null };
    const parsed = reports.map(readPainReport);
    if (parsed.some((r) => !r)) return { state: 'hold', draft: null, stage: null, session: null };
    if (parsed.some((r) => !r!.clearedAt)) return { state: 'paused', reportKey: reportSetKey(pain), openReportIds: parsed.filter((r) => !r!.clearedAt).map((r) => r!.id), draft: null, stage: null, session: null };
    if (await this.continuation.confirmed()) return { state: 'complete', draft: null, stage: null, session: null };
    const draft = await this.drafts.current();
    if (!draft) {
      const legacy = await this.continuation.eligible();
      return legacy ? { state: 'legacy', reportKey: legacy.reportKey, evidenceId: legacy.evidenceId, evidenceDate: legacy.date, draft: null, stage: null, session: null } : { state: 'hold', reportKey: reportSetKey(pain), draft: null, stage: null, session: null };
    }
    const stage = draft.decisions.findIndex((d, i) => i === 2 || !d.evidenceId);
    const pending = await this.approvals.pending();
    const options = (await Promise.all(this.catalog[stage].map(async (template) => {
      if (!this.eligible(stage, template)) return null;
      const snapshot = this.training.currentSession(template);
      if (!snapshot) return null;
      const request = await this.approvals.store.approvedVersion(snapshot.itemId, snapshot.itemVersion) ?? pending.find((r) => r.itemId === snapshot.itemId && r.itemVersion === snapshot.itemVersion);
      return request ? { kind: kinds[stage], itemId: snapshot.itemId, itemVersion: snapshot.itemVersion, requestId: request.id, title: snapshot.content.title, detail: snapshot.content.detail } : null;
    }))).filter((option) => option !== null);
    const selected = draft.stages[stage];
    const template = this.catalog[stage].find((t) => { const snap = this.training.currentSession(t); return this.eligible(stage, t) && snap?.itemId === selected.itemId && snap.itemVersion === selected.itemVersion; });
    const session = draft.decisions[stage].approved && template ? await this.training.returnSession(template) : null;
    const option = options.find((o) => o.itemId === selected.itemId && o.itemVersion === selected.itemVersion);
    return { state: session ? (stage === 2 ? 'complete' : 'ready') : 'approval', draft: { id: draft.id, restDays: draft.restDays, professionalSeen: draft.professionalSeen, keeperView: draft.keeperView }, stage: { index: stage, kind: kinds[stage], itemId: option?.itemId ?? '', itemVersion: option?.itemVersion ?? '', requestId: option?.requestId ?? null, title: option?.title ?? '', detail: option?.detail ?? '', approved: draft.decisions[stage].approved }, options, session: stage === 2 ? null : session };
  }
  async clearance(role: 'parent' | 'keeper', account: string, value: { restDays: number; professionalSeen: boolean; keeperView: string }, date: string, reportKey: string, openReportIds: string[], generation: number) {
    if (role !== 'parent') return false;
    const stages = kinds.map((kind) => ({ kind, itemId: '', itemVersion: '' })) as [ReturnStage, ReturnStage, ReturnStage];
    try {
      if (await this.pain.isPaused()) {
        await this.pain.clear({ account, role }, date, (at, on) => this.drafts.clearAndSave(role, { ...value, stages }, at, on, reportKey, openReportIds, generation));
      } else if (openReportIds.length || !await this.drafts.save(role, { ...value, stages }, reportKey, generation)) return false;
    } catch { return false; }
    for (const [index, templates] of this.catalog.entries()) for (const template of templates) if (this.eligible(index, template)) await this.training.proposeReturn(template);
    return true;
  }
  async approve(role: 'parent' | 'keeper', account: string, draftId: string, index: number, itemId: string, itemVersion: string, generation: number): Promise<boolean> {
    if (role !== 'parent' || !Number.isInteger(index) || index < 0 || index > 2) return false;
    const current = await this.status();
    if (current.draft?.id !== draftId || current.stage?.index !== index || current.stage.approved || !current.options?.some((option) => option.itemId === itemId && option.itemVersion === itemVersion)) return false;
    const template = this.catalog[index].find((t) => { const s = this.training.currentSession(t); return this.eligible(index, t) && s?.itemId === itemId && s.itemVersion === itemVersion; });
    const snap = template && this.training.currentSession(template);
    if (!snap) return false;
    const plan = await this.approvals.store.approvedVersion(snap.itemId, snap.itemVersion) ?? (await this.approvals.pending()).find((r) => r.itemId === snap.itemId && r.itemVersion === snap.itemVersion);
    if (!plan) return false;
    if (plan.state === 'pending') await this.approvals.approve(plan.id, { account, role });
    const items = [snap, ...snap.cards];
    const requests = await Promise.all(items.map((item) => this.approvals.store.approvedVersion(item.itemId, item.itemVersion)));
    if (requests.some((r) => !r)) return false;
    const ids = requests.map((r) => r!.id);
    return this.drafts.selectAndDecide(role, draftId, index, { kind: kinds[index], itemId, itemVersion }, async (tx, stage) => {
      if (stage.itemId !== snap.itemId || stage.itemVersion !== snap.itemVersion) return false;
      for (let i = 0; i < ids.length; i++) {
        const request = readRequest(ids[i], (await tx.get(this.db.collection(APPROVALS_COLLECTION).doc(ids[i]))).data());
        if (!request || request.state !== 'approved' || request.itemId !== items[i].itemId || request.itemVersion !== items[i].itemVersion) return false;
      }
      return true;
    }, ids, generation);
  }
  async session(): Promise<ClientSession | null> {
    const status = await this.status();
    return status.session ? { ...status.session, requiresOnlineStart: true } : null;
  }
  readonly admit = async (tx: import('./firestoreDb.js').FsTx, instance: { itemId: string; itemVersion: string }) => {
    // While the catalog is inactive, preserve ordinary starts only if there is no
    // persisted return record. Read it in this transaction to prevent a race.
    if (!this.enabled) return { allowed: !(await new ReturnActivation(this.db).isActiveIn(tx)) && !(await tx.get(this.db.collection('returnDraft').doc('household'))).exists };
    if (await this.continuation.confirmedIn(tx)) return { allowed: true };
    const decision = await this.drafts.admit(tx, instance.itemId, instance.itemVersion);
    if (!decision.allowed || (!decision.draftId && !decision.completed)) return decision;
    const index = decision.completed ? 2 : decision.stage!;
    const data = asObject((await tx.get(this.db.collection('returnDraft').doc('household'))).data());
    const selected = Array.isArray(data?.stages) ? asObject(data.stages[index]) : null;
    const eligible = this.catalog[index].some((template) => {
      const snap = this.training.currentSession(template);
      return !!snap && this.eligible(index, template) && snap.itemId === selected?.itemId && snap.itemVersion === selected?.itemVersion;
    });
    return eligible ? decision : { allowed: false };
  };
  async confirmContinuation(role: 'parent' | 'keeper', account: string, reportKey: string, evidenceId: string, generation: number): Promise<boolean> {
    return this.continuation.confirm(role, account, reportKey, evidenceId, generation);
  }
  async complete(recordId: string): Promise<boolean> {
    const draft = await this.drafts.current();
    if (!draft) return false;
    const index = draft.decisions.findIndex((d, i) => i < 2 && d.approved && !d.evidenceId);
    if (index < 0) return false;
    return this.drafts.complete('keeper', draft.id, index, recordId, async (tx, stage, id) => {
      const record = readRecord(id, (await tx.get(this.db.collection(HISTORY_COLLECTION).doc(id))).data());
      if (!record || record.outcome !== 'done' || !record.instanceId || record.itemId !== stage.itemId || record.itemVersion !== stage.itemVersion || !record.cards.length || record.cards.some((card) => !card.setsPlanned || card.setsDone !== card.setsPlanned)) return false;
      // Explicit early timer evidence contradicts completion of the prescribed stage.
      // Legacy records remain governed by the existing completion rule.
      if (record.cards.some((card) => card.timerSets?.some((timer) => timer.status === 'ended-early'))) return false;
      const instance = asObject((await tx.get(this.db.collection(INSTANCE_COLLECTION).doc(record.instanceId))).data());
      return !!instance && instance.recordId === id && instance.returnDraftId === draft.id && instance.returnStage === index && instance.itemId === stage.itemId && instance.itemVersion === stage.itemVersion && JSON.stringify(instance.cards) === JSON.stringify(record.cards.map((c) => ({ cardId: c.cardId, itemVersion: c.itemVersion })));
    });
  }
}

export function registerReturnRoutes(app: FastifyInstance, deps: { flow: ReturnFlow; roles: RoleStore; gate: ResetPainGate; currentGeneration: () => number }): void {
  const role = async (account: string) => deps.roles.roleFor(account);
  app.get('/api/return/status', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    if (await role(req.identity!.account) !== 'parent') return reply.code(403).send({ error: 'forbidden' });
    return deps.flow.status();
  });
  app.post<{ Body: { restDays?: unknown; professionalSeen?: unknown; keeperView?: unknown; date?: unknown; reportKey?: unknown; openReportIds?: unknown } }>('/api/return/clearance', async (req, reply) => {
    if (await role(req.identity!.account) !== 'parent') return reply.code(403).send({ error: 'forbidden' });
    const b = req.body ?? {};
    if (typeof b.restDays !== 'number' || typeof b.professionalSeen !== 'boolean' || typeof b.keeperView !== 'string' || typeof b.reportKey !== 'string' || !/^[a-f0-9]{64}$/.test(b.reportKey) || !Array.isArray(b.openReportIds) || !b.openReportIds.every((id) => typeof id === 'string')) return reply.code(400).send({ error: 'invalid' });
    const generation = requestGeneration(req.headers[GENERATION_HEADER]);
    if (generation === null || generation !== deps.currentGeneration()) return reply.code(409).send({ error: 'stale_generation' });
    if (!deps.gate.beginWrite()) return reply.code(503).send({ error: 'reset_in_progress' });
    const date = typeof b.date === 'string' && DATE_RE.test(b.date) ? b.date : utcDate(new Date());
    try {
      const result = await deps.flow.clearance('parent', req.identity!.account, { restDays: b.restDays, professionalSeen: b.professionalSeen, keeperView: b.keeperView }, date, b.reportKey, b.openReportIds, generation);
      return result ? { ok: true } : reply.code(409).send({ error: 'unavailable' });
    } finally { deps.gate.endWrite(); }
  });
  app.post<{ Params: { stage: string }; Body: { draftId?: unknown; itemId?: unknown; itemVersion?: unknown } }>('/api/return/stages/:stage/approve', async (req, reply) => {
    if (await role(req.identity!.account) !== 'parent') return reply.code(403).send({ error: 'forbidden' });
    const index = kinds.indexOf(req.params.stage as typeof kinds[number]);
    if (index < 0 || typeof req.body?.draftId !== 'string' || typeof req.body.itemId !== 'string' || typeof req.body.itemVersion !== 'string') return reply.code(400).send({ error: 'invalid' });
    const generation = requestGeneration(req.headers[GENERATION_HEADER]);
    if (generation === null || generation !== deps.currentGeneration()) return reply.code(409).send({ error: 'stale_generation' });
    if (!deps.gate.beginWrite()) return reply.code(503).send({ error: 'reset_in_progress' });
    try { return await deps.flow.approve('parent', req.identity!.account, req.body.draftId, index, req.body.itemId, req.body.itemVersion, generation) ? { ok: true } : reply.code(409).send({ error: 'unavailable' }); }
    catch { return reply.code(409).send({ error: 'unavailable' }); }
    finally { deps.gate.endWrite(); }
  });
  app.post<{ Body: { reportKey?: unknown; evidenceId?: unknown } }>('/api/return/continuation', async (req, reply) => {
    if (await role(req.identity!.account) !== 'parent') return reply.code(403).send({ error: 'forbidden' });
    if (typeof req.body?.reportKey !== 'string' || typeof req.body.evidenceId !== 'string') return reply.code(400).send({ error: 'invalid' });
    const generation = requestGeneration(req.headers[GENERATION_HEADER]);
    if (generation === null || generation !== deps.currentGeneration()) return reply.code(409).send({ error: 'stale_generation' });
    if (!deps.gate.beginWrite()) return reply.code(503).send({ error: 'reset_in_progress' });
    try { return await deps.flow.confirmContinuation('parent', req.identity!.account, req.body.reportKey, req.body.evidenceId, generation) ? { ok: true } : reply.code(409).send({ error: 'unavailable' }); }
    catch { return reply.code(409).send({ error: 'unavailable' }); }
    finally { deps.gate.endWrite(); }
  });
}

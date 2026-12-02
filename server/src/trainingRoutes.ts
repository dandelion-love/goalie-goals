// HTTP routes for the session player: today's session, the approved card library and card
// figures. Everything served here is an approved item version; the role check runs on the
// server for every route.

import type { FastifyInstance } from 'fastify';
import type { RoleStore } from './roles.js';
import { DATE_RE, utcDate, type TrainingService } from './training.js';
import type { Clock } from './approvals.js';
import type { HistoryService, StartGuard } from './history.js';
import type { ResetPainGate } from './householdReset.js';
import { GENERATION_HEADER, requestGeneration } from './generation.js';
import type { ReturnFlow } from './returnFlow.js';
import { APPROVALS_COLLECTION, readRequest } from './approvals.js';
import { asObject, type FsDb } from './firestoreDb.js';
import { evidenceRevisionRef, readEvidenceRevision } from './evidenceRevision.js';
import { PAIN_COLLECTION, PAIN_DOC, readPainReport } from './pain.js';
import { SCHEDULE_COLLECTION, SCHEDULE_DOC } from './schedule.js';
import { WeeklyPlan } from './weeklyPlan.js';

export function registerTrainingRoutes(
  app: FastifyInstance,
  {
    training,
    roles,
    clock = () => new Date(),
    isPaused = async () => false,
    returnPending = async () => false,
    history, gate, currentGeneration, returnFlow, startGuard, db,
  }: { training: TrainingService; roles: RoleStore; clock?: Clock; isPaused?: () => Promise<boolean>; returnPending?: () => Promise<boolean>; history?: HistoryService; gate?: ResetPainGate; currentGeneration?: () => number; returnFlow?: ReturnFlow; startGuard?: StartGuard; db?: FsDb },
): void {
  async function allowed(account: string): Promise<boolean> {
    const role = await roles.roleFor(account);
    return role === 'keeper' || role === 'parent';
  }

  const validProposalDate = (date: string) => {
    if (!DATE_RE.test(date)) return false;
    const value = Date.parse(`${date}T00:00:00Z`), now = Date.parse(`${utcDate(clock())}T00:00:00Z`);
    return Number.isFinite(value) && new Date(value).toISOString().slice(0, 10) === date && value >= now - 86400000 && value <= now + 28 * 86400000;
  };
  const scheduleMatches = async () => {
    if (!db || !(training.plan instanceof WeeklyPlan)) return false;
    const snap = await db.collection(SCHEDULE_COLLECTION).doc(SCHEDULE_DOC).get();
    const changes = snap.exists ? asObject(snap.data())?.changes : [];
    return Array.isArray(changes) && JSON.stringify(changes) === JSON.stringify(training.plan.changeLog());
  };
  const proposalAllowed = async () => await scheduleMatches() && !(await isPaused()) && (!(await returnPending()) || (await returnFlow?.status())?.state === 'complete');
  app.get<{ Querystring: { start?: string } }>('/api/training/paused-spring-options', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    if (await roles.roleFor(req.identity!.account) !== 'parent') return reply.code(403).send({ error: 'forbidden' });
    const start = req.query.start;
    if (!start || !validProposalDate(start)) return reply.code(400).send({ error: 'invalid' });
    if (!(await proposalAllowed())) return { options: [], held: true };
    const options = await training.pausedSpringOptions(start);
    return { options: options.filter((option) => validProposalDate(option.date)), held: false };
  });
  app.get<{ Querystring: { date?: string; cardVersion?: string } }>('/api/training/paused-spring-preview', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    if (await roles.roleFor(req.identity!.account) !== 'parent') return reply.code(403).send({ error: 'forbidden' });
    const { date, cardVersion } = req.query;
    if (!date || !cardVersion || !validProposalDate(date)) return reply.code(400).send({ error: 'invalid' });
    if (!(await proposalAllowed())) return reply.code(409).send({ error: 'held' });
    return await training.previewPausedSpring(date, cardVersion) ?? reply.code(409).send({ error: 'unavailable' });
  });
  app.post<{ Body: { date?: string; cardVersion?: string; sessionVersion?: string } }>('/api/training/paused-spring-proposal', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    if (await roles.roleFor(req.identity!.account) !== 'parent') return reply.code(403).send({ error: 'forbidden' });
    if (gate && !gate.beginWrite()) return reply.code(409).send({ error: 'reset-in-progress' });
    try {
      if (currentGeneration && requestGeneration(req.headers[GENERATION_HEADER]) !== currentGeneration()) return reply.code(409).send({ error: 'stale_generation' });
      const { date, cardVersion, sessionVersion } = req.body ?? {};
      if (typeof date !== 'string' || typeof cardVersion !== 'string' || typeof sessionVersion !== 'string' || !validProposalDate(date)) return reply.code(400).send({ error: 'invalid' });
      if (!(await proposalAllowed())) return reply.code(409).send({ error: 'held' });
      const proposal = await training.proposePausedSpring(date, cardVersion, sessionVersion);
      return proposal ? { requestId: proposal.id, state: proposal.state } : reply.code(409).send({ error: 'unavailable' });
    } finally { gate?.endWrite(); }
  });

  // Today's approved session, or the fallback (last approved version, else rest).
  // `?date=YYYY-MM-DD` is the device's local date; the server's UTC date otherwise.
  app.get<{ Querystring: { date?: string } }>('/api/training/today', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    if (!(await allowed(req.identity!.account))) return reply.code(403).send({ error: 'forbidden' });
    const date = typeof req.query.date === 'string' && DATE_RE.test(req.query.date) ? req.query.date : utcDate(clock());
    const today = await training.today(date);
    // Paused after a pain report: rest only, nothing to train, until a parent clears it.
    if (await isPaused()) return { ...today, paused: true, today: null, lastApproved: null };
    if (await returnPending()) {
      if ((await returnFlow?.status())?.state === 'complete') return { ...today, paused: false, returnPending: false };
      const session = await returnFlow?.session() ?? null;
      return { ...today, paused: false, returnPending: !session, returnStage: !!session, planned: !!session, today: session, lastApproved: null };
    }
    return { ...today, paused: false };
  });

  // The keeper starts a session. Recorded so an approval it uses can no longer be undone; a
  // version that is no longer approved (the parent just undid it) is refused with 409.
  // `late: true`: the device queued this start and could not send it at the Start tap (story
  // #94). If the parent's undo landed first, the session still counts: it is recorded and
  // audited as started before the undo reached the device.
  // Only on the day of the undo: an old undo never reopens a session.
  app.post<{ Body: { itemId?: unknown; itemVersion?: unknown; late?: unknown; date?: unknown; instanceId?: unknown } | undefined }>(
    '/api/training/started',
    async (req, reply) => {
      reply.header('cache-control', 'no-store');
      const account = req.identity!.account;
      const role = await roles.roleFor(account);
      if (role !== 'keeper' && role !== 'parent') return reply.code(403).send({ error: 'forbidden' });
      const { itemId, itemVersion, late, date, instanceId } = req.body ?? {};
      if (typeof itemId !== 'string' || typeof itemVersion !== 'string') {
        return reply.code(400).send({ error: 'invalid' });
      }
      const special = itemId.startsWith('session-spring-legs-paused-');
      let expectedRevision: unknown = null;
      let expectedSchedule = '';
      if (special) {
        const scheduled = itemId.slice('session-spring-legs-paused-'.length);
        if (!db || typeof date !== 'string' || date !== scheduled || !validProposalDate(date) || late === true || typeof instanceId !== 'string') return reply.code(409).send({ error: 'online_start_required' });
        const revision = await evidenceRevisionRef(db).get();
        expectedRevision = revision.exists ? revision.get('value') : null;
        const schedule = await db.collection(SCHEDULE_COLLECTION).doc(SCHEDULE_DOC).get();
        const changes = schedule.exists ? asObject(schedule.data())?.changes : [];
        if (!(training.plan instanceof WeeklyPlan) || !Array.isArray(changes) || JSON.stringify(changes) !== JSON.stringify(training.plan.changeLog())) return reply.code(409).send({ error: 'unavailable' });
        expectedSchedule = JSON.stringify(changes);
        const restored = await training.restorePausedSpring(date);
        if (!restored || restored.itemId !== itemId || restored.itemVersion !== itemVersion) return reply.code(409).send({ error: 'not_approved' });
      }
      if (instanceId !== undefined && (typeof instanceId !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(instanceId) || !history)) return reply.code(400).send({ error: 'invalid' });
      if (gate && !gate.beginWrite()) return reply.code(409).send({ error: 'reset-in-progress' });
      try {
      if (currentGeneration && requestGeneration(req.headers[GENERATION_HEADER]) !== currentGeneration()) return reply.code(409).send({ error: 'stale_generation' });
      if (await isPaused()) return reply.code(409).send({ error: 'paused' });
      const pending = await returnPending();
      const returnState = pending ? (await returnFlow?.status())?.state : undefined;
      const activeReturn = pending && returnState !== 'complete';
      if (activeReturn && !returnFlow) return reply.code(409).send({ error: 'return_pending' });
      if (activeReturn && returnState !== 'ready') return reply.code(409).send({ error: 'return_pending' });
      if (activeReturn && (typeof instanceId !== 'string' || late === true)) return reply.code(409).send({ error: 'online_start_required' });
      const applyGuard = !!startGuard && !!db;
      const refs = applyGuard && late !== true ? await training.approvalRefs(itemId, itemVersion) : null;
      if (applyGuard && late !== true && !refs) return reply.code(409).send({ error: 'not_approved' });
      const guarded: StartGuard | undefined = applyGuard && db ? async (tx, instance) => {
        const admitted = await startGuard(tx, instance);
        if (!admitted.allowed) return admitted;
        if (special) {
          if (await readEvidenceRevision(tx, evidenceRevisionRef(db)) !== expectedRevision) return { allowed: false };
          const schedule = await tx.get(db.collection(SCHEDULE_COLLECTION).doc(SCHEDULE_DOC));
          if (JSON.stringify(schedule.exists ? asObject(schedule.data())?.changes : []) !== expectedSchedule) return { allowed: false };
          const pain = await tx.get(db.collection(PAIN_COLLECTION).doc(PAIN_DOC));
          const reports = pain.exists ? asObject(pain.data())?.reports : [];
          if (!Array.isArray(reports)) return { allowed: false };
          const parsed = reports.map(readPainReport);
          if (parsed.some((report) => !report || !report.clearedAt)) return { allowed: false };
        }
        for (const ref of refs ?? []) {
          const request = readRequest(ref.id, (await tx.get(db.collection(APPROVALS_COLLECTION).doc(ref.id))).data());
          if (!request || request.state !== 'approved' || request.itemId !== ref.itemId || request.itemVersion !== ref.itemVersion) return { allowed: false };
        }
        return admitted;
      } : undefined;
      const bind = () => typeof instanceId === 'string' ? history!.startInstance(instanceId, itemId, itemVersion, late === true, typeof date === 'string' ? date : undefined, guarded) : guarded && db ? db.runTransaction(async (tx) => (await guarded(tx, { id: '', itemId, itemVersion, cards: [], recordId: null })).allowed) : Promise.resolve(true);
      let started = await training.markStarted(itemId, itemVersion, bind);
      let wasLate = false;
      if (!started &&
        late === true &&
        typeof date === 'string' &&
        (await training.markStartedLate(itemId, itemVersion, { account, role }, date, bind))) {
        started = true;
        wasLate = true;
      }
      if (!started) return reply.code(409).send({ error: 'not_approved' });
      return wasLate ? { ok: true, late: true } : { ok: true };
      } finally { gate?.endWrite(); }
    },
  );

  // The keeper's card library: the latest approved version of each card.
  app.get('/api/training/cards', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    if (!(await allowed(req.identity!.account))) return reply.code(403).send({ error: 'forbidden' });
    return { cards: await training.approvedCards() };
  });

  app.get('/api/training/collection', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    if (!(await allowed(req.identity!.account))) return reply.code(403).send({ error: 'forbidden' });
    return { exercises: await training.collectionExercises() };
  });

  // A card's figure, for an approved version only. Served as an image with no active content.
  app.get<{ Params: { id: string }; Querystring: { v?: string } }>(
    '/api/training/cards/:id/figure.svg',
    async (req, reply) => {
      if (!(await allowed(req.identity!.account))) {
        return reply.code(403).header('cache-control', 'no-store').send({ error: 'forbidden' });
      }
      const svg = await training.figure(req.params.id, String(req.query.v ?? ''));
      if (svg === null) return reply.code(404).header('cache-control', 'no-store').send({ error: 'not found' });
      return reply
        .header('content-type', 'image/svg+xml; charset=utf-8')
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'")
        // A version never changes, but approval can be withdrawn: keep it private and short.
        .header('cache-control', 'private, max-age=300')
        .send(svg);
    },
  );
}

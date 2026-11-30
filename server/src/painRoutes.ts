// HTTP routes for "something hurts". Report content is never logged: no handler here writes to
// the request logger, and errors answer with a code only, never an echo of the body.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Role, RoleStore } from './roles.js';
import type { ResetPainGate } from './householdReset.js';
import { GENERATION_HEADER, requestGeneration } from './generation.js';
import { DATE_RE, utcDate } from './training.js';
import { PainError, type PainReport, type PainService } from './pain.js';

const STATUS: Record<PainError['code'], number> = { forbidden: 403, invalid: 400, not_paused: 409, already_marked: 409 };

/** The parent reads the report to look after the keeper; the keeper's device needs ids only. */
function reportFor(role: Role, r: PainReport) {
  if (role === 'parent') {
    return {
      id: r.id,
      bodyArea: r.bodyArea,
      note: r.note,
      date: r.date,
      at: r.at.toISOString(),
      // Story 104: when the keeper marked it "Tapped by mistake"; the pause still holds.
      mistakeAt: r.mistakeAt?.toISOString() ?? null,
    };
  }
  // The keeper's device learns only that the note is in, so every device shows the same screen.
  return r.mistakeAt ? { id: r.id, date: r.date, mistake: true } : { id: r.id, date: r.date };
}

export function registerPainRoutes(
  app: FastifyInstance,
  { pain, roles, gate, currentGeneration, requireReturnDetails = false, clearLegacy, clock = () => new Date() }: { pain: PainService; roles: RoleStore; gate?: ResetPainGate; currentGeneration?: () => number; requireReturnDetails?: boolean | (() => Promise<boolean>); clearLegacy?: (at: Date, date: string) => Promise<PainReport[]>; clock?: () => Date },
): void {
  const dateOf = (value: unknown) => (typeof value === 'string' && DATE_RE.test(value) ? value : utcDate(clock()));

  async function roleOf(req: FastifyRequest, reply: FastifyReply): Promise<Role | null> {
    reply.header('cache-control', 'no-store');
    const role = await roles.roleFor(req.identity!.account);
    if (role !== 'keeper' && role !== 'parent') {
      await reply.code(403).send({ error: 'forbidden' });
      return null;
    }
    return role;
  }

  function fail(reply: FastifyReply, e: unknown) {
    if (e instanceof PainError) return reply.code(STATUS[e.code]).send({ error: e.code });
    // Never pass the error on to the logger with the request: answer without detail.
    return reply.code(500).send({ error: 'failed' });
  }

  app.post<{ Body: { id?: unknown; bodyArea?: unknown; note?: unknown; date?: unknown } | undefined }>(
    '/api/pain',
    async (req, reply) => {
      const role = await roleOf(req, reply);
      if (!role) return reply;
      const b = req.body ?? {};
      if (gate && !gate.beginWrite()) return reply.code(503).send({ error: 'reset_in_progress' });
      try {
        if (currentGeneration && requestGeneration(req.headers[GENERATION_HEADER]) !== currentGeneration()) {
          return reply.code(409).send({ error: 'stale_generation' });
        }
        const report = await pain.report(
          { account: req.identity!.account, role },
          {
            id: typeof b.id === 'string' ? b.id : '',
            bodyArea: b.bodyArea as never,
            note: typeof b.note === 'string' ? b.note : null,
            date: dateOf(b.date),
          },
        );
        return { paused: true, report: reportFor(role, report) };
      } catch (e) {
        return fail(reply, e);
      } finally {
        gate?.endWrite();
      }
    },
  );

  app.get('/api/pain/status', async (req, reply) => {
    const role = await roleOf(req, reply);
    if (!role) return reply;
    const s = await pain.status();
    return { paused: s.paused, since: s.since, reports: s.open.map((r) => reportFor(role, r)) };
  });

  // Story 104: "Tapped by mistake". Both roles reach the service, so a parent's attempt, a note
  // with no open pause and a second note are refused there and logged. Only the two ids are
  // read: the note carries no text.
  app.post<{ Body: { id?: unknown; reportId?: unknown } | undefined }>('/api/pain/mistake', async (req, reply) => {
    const role = await roleOf(req, reply);
    if (!role) return reply;
    const b = req.body ?? {};
    try {
      const r = await pain.markMistake(
        { account: req.identity!.account, role },
        { id: typeof b.id === 'string' ? b.id : '', reportId: typeof b.reportId === 'string' ? b.reportId : '' },
      );
      return { paused: !r.clearedAt, report: reportFor(role, r) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  // Both roles reach the service, so a keeper's attempt is refused there and logged.
  app.post<{ Body: { date?: unknown } | undefined }>('/api/pain/clear', async (req, reply) => {
    const role = await roleOf(req, reply);
    if (!role) return reply;
    try {
      if (role === 'parent' && (typeof requireReturnDetails === 'function' ? await requireReturnDetails() : requireReturnDetails)) return reply.code(409).send({ error: 'return_details_required' });
    } catch { return reply.code(503).send({ error: 'unavailable' }); }
    try {
      const cleared = await pain.clear({ account: req.identity!.account, role }, dateOf(req.body?.date), clearLegacy);
      return { paused: false, cleared: cleared.length };
    } catch (e) {
      return fail(reply, e);
    }
  });
}

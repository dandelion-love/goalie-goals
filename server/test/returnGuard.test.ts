import { expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { TestSigner } from '../src/devIdentity.js';
import { IDENTITY_HEADER, ProxyJwtVerifier } from '../src/identity.js';
import { FakeFirestore } from './fakeFirestore.js';
import { ReturnGuard } from '../src/returnGuard.js';

it('preserves ordinary flows before the marker and fails closed across two instances and restart afterward', async () => {
  const db = new FakeFirestore(), signer = new TestSigner(), audience = '/test/guard-baseline';
  const boot = () => buildApp({ config: { audience, devMockIdentity: false, devMockAccount: '', roleSeed: 'sam@example.com=parent;kai@example.com=keeper', roleStore: 'memory', scheduleStore: 'firestore', port: 0, webRoot: '', production: false }, verifier: new ProxyJwtVerifier(audience, signer.keys), firestore: db });
  const a = await boot(); let b = await boot();
  const headers = (account: string) => ({ [IDENTITY_HEADER]: signer.sign({ account, audience }) });
  const get = (app: typeof a, url: string, account = 'kai@example.com') => app.inject({ method: 'GET', url, headers: headers(account) });
  const post = (app: typeof a, url: string, payload: object, account = 'sam@example.com') => app.inject({ method: 'POST', url, headers: headers(account), payload });
  try {
    const requests = (await get(a, '/api/approvals/pending', 'sam@example.com')).json().requests as { id: string }[];
    for (const request of requests) await post(a, `/api/approvals/${request.id}/approve`, {});
    const before = (await get(a, '/api/training/today?date=2026-01-07')).json();
    const session = before.today ?? before.lastApproved;
    expect(session).toBeTruthy();
    expect((await get(a, '/api/return/status')).statusCode).toBe(404);
    expect((await post(a, '/api/pain', { id: 'fixture-legacy-report', bodyArea: 'knee', date: '2026-01-07' }, 'kai@example.com')).statusCode).toBe(200);
    expect((await post(b, '/api/pain/clear', { date: '2026-01-08' })).statusCode).toBe(200);
    const start = { itemId: session.itemId, itemVersion: session.itemVersion, instanceId: 'fixture-legacy-start', date: new Date().toISOString().slice(0, 10), late: false };
    expect((await post(b, '/api/training/started', start, 'kai@example.com')).statusCode).toBe(200);
    const instance = (await db.collection('sessionInstances').doc(start.instanceId).get()).data() as Record<string, unknown>;
    expect(instance).toMatchObject({ itemId: start.itemId, itemVersion: start.itemVersion, plannedDate: start.date, late: false });
    expect(Number.isFinite(Date.parse(instance.startedAt as string))).toBe(true);
    const oldStart = { ...start, instanceId: 'fixture-old-start', date: '2026-01-08' };
    expect((await post(b, '/api/training/started', oldStart, 'kai@example.com')).statusCode).toBe(200);
    expect((await db.collection('sessionInstances').doc(oldStart.instanceId).get()).data()).toMatchObject({ late: true });
    await db.collection('returnActivation').doc('household').create({ version: 1 });
    const held = (await get(b, '/api/training/today?date=2026-01-07')).json();
    expect(held.returnPending).toBe(true);
    expect(held.today).toBeNull(); expect(held.lastApproved).toBeNull();
    expect((await get(a, '/api/return/status')).statusCode).toBe(503);
    expect((await post(a, '/api/training/started', { ...start, instanceId: 'fixture-held-start' }, 'kai@example.com')).statusCode).toBe(409);
    expect((await post(a, '/api/training/started', { itemId: start.itemId, itemVersion: start.itemVersion }, 'kai@example.com')).statusCode).toBe(409);
    expect((await post(a, '/api/pain', { id: 'fixture-new-report', bodyArea: 'knee', date: '2026-01-09' }, 'kai@example.com')).statusCode).toBe(200);
    expect((await post(b, '/api/pain/clear', { date: '2026-01-10' })).statusCode).toBe(409);
    await b.close(); b = await boot();
    expect((await post(b, '/api/pain/clear', { date: '2026-01-10' })).statusCode).toBe(409);
    expect((await get(b, '/api/pain/status')).json().paused).toBe(true);
  } finally { await a.close(); await b.close(); }
});

it('holds legacy flows for a persisted draft even without an activation marker', async () => {
  const db = new FakeFirestore();
  const guard = new ReturnGuard(db);
  expect(await guard.blocked()).toBe(false);
  await db.collection('returnDraft').doc('household').create({ fixture: true });
  expect(await guard.blocked()).toBe(true);
  expect(await guard.clearLegacy(new Date(), '2026-01-08')).toEqual([]);
});

it.each(['bound', 'unbound', 'clear'])('rechecks the marker inside a racing %s transaction', async (kind) => {
  const db = new FakeFirestore(), signer = new TestSigner(), audience = '/test/guard-race';
  const app = await buildApp({ config: { audience, devMockIdentity: false, devMockAccount: '', roleSeed: 'sam@example.com=parent;kai@example.com=keeper', roleStore: 'memory', scheduleStore: 'firestore', port: 0, webRoot: '', production: false }, verifier: new ProxyJwtVerifier(audience, signer.keys), firestore: db });
  const headers = (account: string) => ({ [IDENTITY_HEADER]: signer.sign({ account, audience }) });
  const post = (url: string, payload: object, account = 'sam@example.com') => app.inject({ method: 'POST', url, headers: headers(account), payload });
  try {
    const requests = (await app.inject({ method: 'GET', url: '/api/approvals/pending', headers: headers('sam@example.com') })).json().requests as { id: string }[];
    for (const request of requests) await post(`/api/approvals/${request.id}/approve`, {});
    const before = (await app.inject({ method: 'GET', url: '/api/training/today?date=2026-01-07', headers: headers('kai@example.com') })).json();
    const session = before.today ?? before.lastApproved;
    if (kind === 'clear') expect((await post('/api/pain', { id: 'fixture-racing-report', bodyArea: 'knee', date: '2026-01-07' }, 'kai@example.com')).statusCode).toBe(200);
    vi.spyOn(ReturnGuard.prototype, 'blocked').mockImplementationOnce(async () => {
      await db.collection('returnActivation').doc('household').create({ version: 1 });
      return false;
    });
    const response = kind === 'clear'
      ? await post('/api/pain/clear', { date: '2026-01-08' })
      : await post('/api/training/started', { itemId: session.itemId, itemVersion: session.itemVersion, ...(kind === 'bound' ? { instanceId: 'fixture-racing-start' } : {}) }, 'kai@example.com');
    expect(response.statusCode).toBe(409);
    if (kind === 'clear') expect((await app.inject({ method: 'GET', url: '/api/pain/status', headers: headers('kai@example.com') })).json().paused).toBe(true);
  } finally { vi.restoreAllMocks(); await app.close(); }
});

import { expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { TestSigner } from '../src/devIdentity.js';
import { IDENTITY_HEADER, ProxyJwtVerifier } from '../src/identity.js';
import { STARTER_SESSION } from '../src/training.js';
import { FakeFirestore } from './fakeFirestore.js';
import { ReturnActivation } from '../src/returnActivation.js';

it('preserves legacy clearance without exposing staged routes when no registry is active', async () => {
  const db = new FakeFirestore(), signer = new TestSigner(), audience = '/test/inactive-return';
  const boot = () => buildApp({ config: { audience, devMockIdentity: false, devMockAccount: '', roleSeed: 'sam@example.com=parent;kai@example.com=keeper', roleStore: 'memory', scheduleStore: 'firestore', port: 0, webRoot: '', production: false }, verifier: new ProxyJwtVerifier(audience, signer.keys), firestore: db });
  let app = await boot();
  const headers = (account: string) => ({ [IDENTITY_HEADER]: signer.sign({ account, audience }) });
  const get = (url: string, account = 'kai@example.com') => app.inject({ method: 'GET', url, headers: headers(account) });
  const post = (url: string, payload: object, account = 'sam@example.com') => app.inject({ method: 'POST', url, headers: headers(account), payload });
  try {
    for (const request of (await get('/api/approvals/pending', 'sam@example.com')).json().requests) await post(`/api/approvals/${request.id}/approve`, {});
    const before = (await get('/api/training/today?date=2026-01-07')).json();
    const session = before.today ?? before.lastApproved;
    expect(session).toBeTruthy();
    expect((await post('/api/pain', { id: 'fixture-legacy-report', bodyArea: 'knee', date: '2026-01-07' }, 'kai@example.com')).statusCode).toBe(200);
    expect((await get('/api/training/today?date=2026-01-07')).json().today).toBeNull();
    expect((await post('/api/pain/clear', { date: '2026-01-08' })).statusCode).toBe(200);
    expect((await get('/api/return/status', 'sam@example.com')).statusCode).toBe(404);
    expect((await get('/api/training/today?date=2026-01-07')).json().today ?? (await get('/api/training/today?date=2026-01-07')).json().lastApproved).toBeTruthy();
    await app.close(); app = await boot();
    expect((await post('/api/training/started', { itemId: session.itemId, itemVersion: session.itemVersion, instanceId: 'fixture-legacy-start' }, 'kai@example.com')).statusCode).toBe(200);
  } finally { await app.close(); }
});

it('keeps an existing staged draft held if an active catalog becomes unavailable', async () => {
  const db = new FakeFirestore(), signer = new TestSigner(), audience = '/test/disabled-existing-draft';
  const fixture = (id: string) => ({ ...STARTER_SESSION, id });
  const boot = (active: boolean) => buildApp({ config: { audience, devMockIdentity: false, devMockAccount: '', roleSeed: 'sam@example.com=parent;kai@example.com=keeper', roleStore: 'memory', scheduleStore: 'firestore', port: 0, webRoot: '', production: false }, verifier: new ProxyJwtVerifier(audience, signer.keys), firestore: db, ...(active ? { syntheticReturnCatalog: [[fixture('fixture-technique')], [fixture('fixture-part')], [fixture('fixture-plan')]] as [[typeof STARTER_SESSION], [typeof STARTER_SESSION], [typeof STARTER_SESSION]] } : {}) });
  let app = await boot(true);
  const headers = (account: string) => ({ [IDENTITY_HEADER]: signer.sign({ account, audience }) });
  const get = (url: string, account = 'kai@example.com') => app.inject({ method: 'GET', url, headers: headers(account) });
  const post = (url: string, payload: object, account = 'sam@example.com') => app.inject({ method: 'POST', url, headers: headers(account), payload });
  try {
    for (const request of (await get('/api/approvals/pending', 'sam@example.com')).json().requests) await post(`/api/approvals/${request.id}/approve`, {});
    const before = (await get('/api/training/today?date=2026-01-07')).json();
    const session = before.today ?? before.lastApproved;
    expect((await post('/api/pain', { id: 'fixture-active-report', bodyArea: 'knee', date: '2026-01-07' }, 'kai@example.com')).statusCode).toBe(200);
    const reportKey = (await get('/api/return/status', 'sam@example.com')).json().reportKey;
    expect((await post('/api/return/clearance', { date: '2026-01-08', restDays: 1, professionalSeen: false, keeperView: 'Ready', reportKey, openReportIds: ['fixture-active-report'] })).statusCode).toBe(200);
    await app.close(); app = await boot(false);
    expect((await get('/api/return/status', 'sam@example.com')).statusCode).toBe(503);
    const held = (await get('/api/training/today?date=2026-01-07')).json();
    expect(held.today).toBeNull(); expect(held.lastApproved).toBeNull();
    expect((await post('/api/training/started', { itemId: session.itemId, itemVersion: session.itemVersion, instanceId: 'fixture-disabled-start' }, 'kai@example.com')).statusCode).toBe(409);
    expect((await post('/api/pain', { id: 'fixture-new-report', bodyArea: 'knee', date: '2026-01-09' }, 'kai@example.com')).statusCode).toBe(200);
    expect((await post('/api/pain/clear', { date: '2026-01-10' })).statusCode).toBe(409);
    await app.close(); app = await boot(true);
    expect((await get('/api/training/today?date=2026-01-07')).json().today).toBeNull();
    expect((await post('/api/training/started', { itemId: session.itemId, itemVersion: session.itemVersion, instanceId: 'fixture-reactivated-start' }, 'kai@example.com')).statusCode).toBe(409);
  } finally { await app.close(); }
});

it('does not allow an inactive instance to clear a new report while an active instance serves the household', async () => {
  const db = new FakeFirestore(), signer = new TestSigner(), audience = '/test/mixed-return';
  const fixture = (id: string) => ({ ...STARTER_SESSION, id });
  const boot = (active: boolean) => buildApp({ config: { audience, devMockIdentity: false, devMockAccount: '', roleSeed: 'sam@example.com=parent;kai@example.com=keeper', roleStore: 'memory', scheduleStore: 'firestore', port: 0, webRoot: '', production: false }, verifier: new ProxyJwtVerifier(audience, signer.keys), firestore: db, ...(active ? { syntheticReturnCatalog: [[fixture('fixture-technique')], [fixture('fixture-part')], [fixture('fixture-plan')]] as [[typeof STARTER_SESSION], [typeof STARTER_SESSION], [typeof STARTER_SESSION]] } : {}) });
  const active = await boot(true), inactive = await boot(false);
  const headers = (account: string) => ({ [IDENTITY_HEADER]: signer.sign({ account, audience }) });
  try {
    const requests = (await active.inject({ method: 'GET', url: '/api/approvals/pending', headers: headers('sam@example.com') })).json().requests as { id: string }[];
    for (const request of requests) await active.inject({ method: 'POST', url: `/api/approvals/${request.id}/approve`, headers: headers('sam@example.com'), payload: {} });
    const before = (await active.inject({ method: 'GET', url: '/api/training/today?date=2026-01-07', headers: headers('kai@example.com') })).json();
    const session = before.today ?? before.lastApproved;
    expect(session).toBeTruthy();
    const ordinary = { method: 'POST' as const, url: '/api/training/started', headers: headers('kai@example.com'), payload: { itemId: session.itemId, itemVersion: session.itemVersion, instanceId: 'fixture-mixed-start' } };
    expect((await inactive.inject(ordinary)).statusCode).toBe(409);
    expect((await inactive.inject({ ...ordinary, payload: { itemId: session.itemId, itemVersion: session.itemVersion } })).statusCode).toBe(409);
    expect((await inactive.inject({ ...ordinary, payload: { ...ordinary.payload, late: true, date: '2026-01-07' } })).statusCode).toBe(409);
    expect((await active.inject({ method: 'POST', url: '/api/pain', headers: headers('kai@example.com'), payload: { id: 'fixture-mixed-report', bodyArea: 'knee', date: '2026-01-07' } })).statusCode).toBe(200);
    const result = await inactive.inject({ method: 'POST', url: '/api/pain/clear', headers: headers('sam@example.com'), payload: { date: '2026-01-08' } });
    expect(result.statusCode).toBe(409);
    const reportKey = (await active.inject({ method: 'GET', url: '/api/return/status', headers: headers('sam@example.com') })).json().reportKey;
    expect((await active.inject({ method: 'POST', url: '/api/return/clearance', headers: headers('sam@example.com'), payload: { date: '2026-01-08', restDays: 1, professionalSeen: false, keeperView: 'Ready', reportKey, openReportIds: ['fixture-mixed-report'] } })).statusCode).toBe(200);
    expect((await inactive.inject(ordinary)).statusCode).toBe(409);
  } finally { await active.close(); await inactive.close(); }
});

it.each(['unbound', 'late'])('rechecks shared activation transactionally for a racing %s start', async (kind) => {
  const db = new FakeFirestore(), signer = new TestSigner(), audience = '/test/activation-start-race';
  const app = await buildApp({ config: { audience, devMockIdentity: false, devMockAccount: '', roleSeed: 'sam@example.com=parent;kai@example.com=keeper', roleStore: 'memory', scheduleStore: 'firestore', port: 0, webRoot: '', production: false }, verifier: new ProxyJwtVerifier(audience, signer.keys), firestore: db });
  const headers = (account: string) => ({ [IDENTITY_HEADER]: signer.sign({ account, audience }) });
  try {
    const requests = (await app.inject({ method: 'GET', url: '/api/approvals/pending', headers: headers('sam@example.com') })).json().requests as { id: string }[];
    for (const request of requests) await app.inject({ method: 'POST', url: `/api/approvals/${request.id}/approve`, headers: headers('sam@example.com'), payload: {} });
    const before = (await app.inject({ method: 'GET', url: '/api/training/today?date=2026-01-07', headers: headers('kai@example.com') })).json();
    const session = before.today ?? before.lastApproved;
    expect(session).toBeTruthy();
    vi.spyOn(ReturnActivation.prototype, 'isActive').mockImplementationOnce(async () => { await new ReturnActivation(db).activate(); return false; });
    const payload = { itemId: session.itemId, itemVersion: session.itemVersion, ...(kind === 'late' ? { instanceId: 'fixture-racing-start', late: true, date: '2026-01-07' } : {}) };
    const started = await app.inject({ method: 'POST', url: '/api/training/started', headers: headers('kai@example.com'), payload });
    expect(started.statusCode).toBe(409);
  } finally { vi.restoreAllMocks(); await app.close(); }
});

it('rechecks shared activation in the legacy clearance transaction', async () => {
  const db = new FakeFirestore(), signer = new TestSigner(), audience = '/test/activation-clear-race';
  const app = await buildApp({ config: { audience, devMockIdentity: false, devMockAccount: '', roleSeed: 'sam@example.com=parent;kai@example.com=keeper', roleStore: 'memory', scheduleStore: 'firestore', port: 0, webRoot: '', production: false }, verifier: new ProxyJwtVerifier(audience, signer.keys), firestore: db });
  const headers = (account: string) => ({ [IDENTITY_HEADER]: signer.sign({ account, audience }) });
  try {
    expect((await app.inject({ method: 'POST', url: '/api/pain', headers: headers('kai@example.com'), payload: { id: 'fixture-racing-report', bodyArea: 'knee', date: '2026-01-07' } })).statusCode).toBe(200);
    vi.spyOn(ReturnActivation.prototype, 'isActive').mockImplementationOnce(async () => { await new ReturnActivation(db).activate(); return false; });
    expect((await app.inject({ method: 'POST', url: '/api/pain/clear', headers: headers('sam@example.com'), payload: { date: '2026-01-08' } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'GET', url: '/api/pain/status', headers: headers('kai@example.com') })).json().paused).toBe(true);
  } finally { vi.restoreAllMocks(); await app.close(); }
});

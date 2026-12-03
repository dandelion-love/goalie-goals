import { expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { TestSigner } from '../src/devIdentity.js';
import { IDENTITY_HEADER, ProxyJwtVerifier } from '../src/identity.js';
import { FakeFirestore } from './fakeFirestore.js';
import { STARTER_SESSION } from '../src/training.js';

it('does not restore a full session merely because a parent clears a pain report', async () => {
  const db = new FakeFirestore(), signer = new TestSigner(), audience = '/test/return-safety';
  const syntheticReturnCatalog: [[typeof STARTER_SESSION], [typeof STARTER_SESSION], [typeof STARTER_SESSION]] = [[{ ...STARTER_SESSION, id: 'fixture-technique' }], [{ ...STARTER_SESSION, id: 'fixture-part' }], [{ ...STARTER_SESSION, id: 'fixture-plan' }]];
  const boot = () => buildApp({ config: { audience, devMockIdentity: false, devMockAccount: '', roleSeed: 'sam@example.com=parent;kai@example.com=keeper', roleStore: 'memory', scheduleStore: 'firestore', port: 0, webRoot: '', production: false }, verifier: new ProxyJwtVerifier(audience, signer.keys), firestore: db, syntheticReturnCatalog });
  let app = await boot();
  const headers = (account: string) => ({ [IDENTITY_HEADER]: signer.sign({ account, audience }) });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: headers('kai@example.com') });
  const post = (url: string, payload: object, account: string) => app.inject({ method: 'POST', url, headers: headers(account), payload });
  try {
    const requests = (await app.inject({ method: 'GET', url: '/api/approvals/pending', headers: headers('sam@example.com') })).json().requests as { id: string }[];
    for (const request of requests) expect((await post(`/api/approvals/${request.id}/approve`, {}, 'sam@example.com')).statusCode).toBe(200);
    const before = (await get('/api/training/today?date=2026-01-07')).json();
    const session = before.today ?? before.lastApproved;
    expect(session).toBeTruthy();
    expect((await post('/api/pain', { id: 'demo-report-0001', bodyArea: 'knee', date: '2026-01-07' }, 'kai@example.com')).statusCode).toBe(200);
    const reportKey = (await app.inject({ method: 'GET', url: '/api/return/status', headers: headers('sam@example.com') })).json().reportKey;
    expect((await post('/api/return/clearance', { date: '2026-01-08', restDays: 1, professionalSeen: false, keeperView: 'Ready to try', reportKey, openReportIds: ['demo-report-0001'] }, 'sam@example.com')).statusCode).toBe(200);
    const after = (await get('/api/training/today?date=2026-01-07')).json();
    expect(after.returnPending).toBe(true);
    expect(after.today).toBeNull();
    expect(after.lastApproved).toBeNull();
    expect((await post('/api/training/started', { itemId: session.itemId, itemVersion: session.itemVersion }, 'kai@example.com')).statusCode).toBe(409);
    await app.close();
    app = await boot();
    const restarted = (await get('/api/training/today?date=2026-01-07')).json();
    expect(restarted.today).toBeNull();
    expect(restarted.lastApproved).toBeNull();
    expect((await post('/api/training/started', { itemId: session.itemId, itemVersion: session.itemVersion }, 'kai@example.com')).statusCode).toBe(409);
  } finally { await app.close(); }
});

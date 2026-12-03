import { expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { TestSigner } from '../src/devIdentity.js';
import { IDENTITY_HEADER, ProxyJwtVerifier } from '../src/identity.js';
import { painData } from '../src/pain.js';
import { STARTER_SESSION } from '../src/training.js';
import { FakeFirestore } from './fakeFirestore.js';

async function seedLegacy(db: FakeFirestore, mode: 'valid' | 'before-clear' | 'late' | 'zero' | 'missing' = 'valid') {
  const report = { id: 'fixture-old-report', bodyArea: 'knee' as const, note: null, date: '2026-01-01', at: new Date('2026-01-01T10:00:00Z'), reportedBy: 'keeper' as const, clearedAt: new Date('2026-01-02T10:00:00Z'), clearedOn: '2026-01-02', mistakeAt: null, mistakeId: null };
  await db.runTransaction(async (tx) => {
    tx.set(db.collection('painReports').doc('household'), { reports: [painData(report)] });
    if (mode === 'missing') return;
    const itemId = 'session-fixture', itemVersion = 'fixture-version', cardId = 'fixture-card', cardVersion = 'fixture-card-version';
    tx.set(db.collection('sessionInstances').doc('fixture-old-start'), { id: 'fixture-old-start', itemId, itemVersion, recordId: 'fixture-old-record', cards: [{ cardId, itemVersion: cardVersion }], late: mode === 'late', sequence: 1, plannedDate: '2026-01-03', startedAt: mode === 'before-clear' ? '2026-01-01T12:00:00Z' : '2026-01-03T10:00:00Z' });
    tx.set(db.collection('sessionHistory').doc('fixture-old-record'), { itemId, itemVersion, title: 'Synthetic session', date: '2026-01-03', outcome: 'done', at: new Date('2026-01-03T10:30:00Z'), instanceId: 'fixture-old-start', cards: [{ cardId, itemVersion: cardVersion, name: 'Synthetic card', setsDone: mode === 'zero' ? 0 : 1, setsPlanned: 1, dose: { kind: 'reps', reps: 1, perSide: false }, cueIds: [] }] });
  });
}

const catalog = [[{ ...STARTER_SESSION, id: 'fixture-technique' }], [{ ...STARTER_SESSION, id: 'fixture-part' }], [{ ...STARTER_SESSION, id: 'fixture-plan' }]] as [[typeof STARTER_SESSION], [typeof STARTER_SESSION], [typeof STARTER_SESSION]];

it('requires parent confirmation of bound pre-activation activity and invalidates it on new pain', async () => {
  const db = new FakeFirestore(), signer = new TestSigner(), audience = '/test/return-continuation';
  await seedLegacy(db);
  const boot = () => buildApp({ config: { audience, devMockIdentity: false, devMockAccount: '', roleSeed: 'sam@example.com=parent;kai@example.com=keeper', roleStore: 'memory', scheduleStore: 'firestore', port: 0, webRoot: '', production: false }, verifier: new ProxyJwtVerifier(audience, signer.keys), firestore: db, syntheticReturnCatalog: catalog });
  let app = await boot();
  const headers = (account: string) => ({ [IDENTITY_HEADER]: signer.sign({ account, audience }) });
  const get = (url: string, account = 'sam@example.com') => app.inject({ method: 'GET', url, headers: headers(account) });
  const post = (url: string, payload: object, account = 'sam@example.com') => app.inject({ method: 'POST', url, headers: headers(account), payload });
  try {
    for (const request of (await get('/api/approvals/pending')).json().requests) await post(`/api/approvals/${request.id}/approve`, {});
    const offer = (await get('/api/return/status')).json();
    expect(offer.state).toBe('legacy'); expect(offer.evidenceId).toBe('fixture-old-record');
    expect((await get('/api/training/today?date=2026-01-07', 'kai@example.com')).json().today).toBeNull();
    const choice = { reportKey: offer.reportKey, evidenceId: offer.evidenceId };
    expect((await post('/api/return/continuation', choice, 'kai@example.com')).statusCode).toBe(403);
    expect((await post('/api/return/continuation', { ...choice, reportKey: '0'.repeat(64) })).statusCode).toBe(409);
    expect((await post('/api/return/continuation', choice)).statusCode).toBe(200);
    expect((await get('/api/return/status')).json().state).toBe('complete');
    const resumed = (await get('/api/training/today?date=2026-01-07', 'kai@example.com')).json();
    const session = resumed.today ?? resumed.lastApproved;
    expect(session).toBeTruthy();
    expect((await post('/api/training/started', { itemId: session.itemId, itemVersion: session.itemVersion, instanceId: 'fixture-resumed-start' }, 'kai@example.com')).statusCode).toBe(200);
    const audit = (await get('/api/audit')).json().events as { itemId: string; action: string }[];
    expect(audit.some((event) => event.itemId === 'return-continuation' && event.action === 'approved')).toBe(true);
    await app.close(); app = await boot();
    expect((await get('/api/return/status')).json().state).toBe('complete');
    expect((await post('/api/pain', { id: 'fixture-new-report', bodyArea: 'knee', date: '2026-01-08' }, 'kai@example.com')).statusCode).toBe(200);
    expect((await get('/api/return/status')).json().state).toBe('paused');
    expect((await post('/api/return/continuation', choice)).statusCode).toBe(409);
    expect((await post('/api/training/started', { itemId: session.itemId, itemVersion: session.itemVersion, instanceId: 'fixture-stale-start' }, 'kai@example.com')).statusCode).toBe(409);
    const reportKey = (await get('/api/return/status')).json().reportKey;
    expect((await post('/api/return/clearance', { date: '2026-01-09', restDays: 1, professionalSeen: false, keeperView: 'Ready', reportKey, openReportIds: ['fixture-new-report'] })).statusCode).toBe(200);
    expect((await get('/api/return/status')).json().stage.index).toBe(0);
    expect((await get('/api/training/today?date=2026-01-07', 'kai@example.com')).json().today).toBeNull();
  } finally { await app.close(); }
});

it.each(['before-clear', 'late', 'zero', 'missing'] as const)('does not offer continuation for %s evidence', async (mode) => {
  const db = new FakeFirestore(), signer = new TestSigner(), audience = '/test/return-invalid-evidence';
  await seedLegacy(db, mode);
  const app = await buildApp({ config: { audience, devMockIdentity: false, devMockAccount: '', roleSeed: 'sam@example.com=parent;kai@example.com=keeper', roleStore: 'memory', scheduleStore: 'firestore', port: 0, webRoot: '', production: false }, verifier: new ProxyJwtVerifier(audience, signer.keys), firestore: db, syntheticReturnCatalog: catalog });
  try {
    const response = await app.inject({ method: 'GET', url: '/api/return/status', headers: { [IDENTITY_HEADER]: signer.sign({ account: 'sam@example.com', audience }) } });
    expect(response.json().state).toBe('hold');
  } finally { await app.close(); }
});

it('does not treat a changed report set as pre-activation even if timestamps look old', async () => {
  const db = new FakeFirestore(), signer = new TestSigner(), audience = '/test/return-snapshot';
  await seedLegacy(db);
  const app = await buildApp({ config: { audience, devMockIdentity: false, devMockAccount: '', roleSeed: 'sam@example.com=parent;kai@example.com=keeper', roleStore: 'memory', scheduleStore: 'firestore', port: 0, webRoot: '', production: false }, verifier: new ProxyJwtVerifier(audience, signer.keys), firestore: db, syntheticReturnCatalog: catalog });
  try {
    await db.runTransaction(async (tx) => {
      const ref = db.collection('painReports').doc('household'), snapshot = await tx.get(ref);
      const existing = snapshot.get('reports') as object[];
      const added = { id: 'fixture-later-report', bodyArea: 'knee' as const, note: null, date: '2026-01-01', at: new Date('2026-01-01T10:00:00Z'), reportedBy: 'keeper' as const, clearedAt: new Date('2026-01-02T10:00:00Z'), clearedOn: '2026-01-02', mistakeAt: null, mistakeId: null };
      tx.set(ref, { reports: [...existing, painData(added)] });
    });
    const response = await app.inject({ method: 'GET', url: '/api/return/status', headers: { [IDENTITY_HEADER]: signer.sign({ account: 'sam@example.com', audience }) } });
    expect(response.json().state).toBe('hold');
  } finally { await app.close(); }
});

it('refuses a stale continuation across a household generation change', async () => {
  const db = new FakeFirestore(), signer = new TestSigner(), audience = '/test/return-generation';
  await seedLegacy(db);
  const boot = () => buildApp({ config: { audience, devMockIdentity: false, devMockAccount: '', roleSeed: 'sam@example.com=parent;kai@example.com=keeper', roleStore: 'memory', scheduleStore: 'firestore', port: 0, webRoot: '', production: false }, verifier: new ProxyJwtVerifier(audience, signer.keys), firestore: db, syntheticReturnCatalog: catalog });
  let app = await boot();
  const headers = { [IDENTITY_HEADER]: signer.sign({ account: 'sam@example.com', audience }) };
  try {
    const offer = (await app.inject({ method: 'GET', url: '/api/return/status', headers })).json();
    expect(offer.state).toBe('legacy');
    await db.runTransaction(async (tx) => { tx.set(db.collection('householdMeta').doc('generation'), { value: 1 }); });
    expect((await app.inject({ method: 'POST', url: '/api/return/continuation', headers, payload: { reportKey: offer.reportKey, evidenceId: offer.evidenceId } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'GET', url: '/api/return/status', headers })).json().state).toBe('hold');
    await app.close(); app = await boot();
    expect((await app.inject({ method: 'GET', url: '/api/return/status', headers })).json().state).toBe('hold');
  } finally { await app.close(); }
});

it('deletes a confirmed continuation on household reset while retaining the activation guard', async () => {
  const db = new FakeFirestore(), signer = new TestSigner(), audience = '/test/return-reset';
  await seedLegacy(db);
  const app = await buildApp({ config: { audience, devMockIdentity: false, devMockAccount: '', roleSeed: 'sam@example.com=parent;kai@example.com=keeper', roleStore: 'memory', scheduleStore: 'firestore', port: 0, webRoot: '', production: false }, verifier: new ProxyJwtVerifier(audience, signer.keys), firestore: db, syntheticReturnCatalog: catalog });
  const headers = { [IDENTITY_HEADER]: signer.sign({ account: 'sam@example.com', audience }) };
  try {
    const offer = (await app.inject({ method: 'GET', url: '/api/return/status', headers })).json();
    expect((await app.inject({ method: 'POST', url: '/api/return/continuation', headers, payload: { reportKey: offer.reportKey, evidenceId: offer.evidenceId } })).statusCode).toBe(200);
    expect(db.docs.has('returnContinuation/household')).toBe(true);
    expect((await app.inject({ method: 'POST', url: '/api/household/reset', headers, payload: { confirm: 'RESET', date: '2026-01-07' } })).statusCode).toBe(200);
    expect(db.docs.has('returnContinuation/household')).toBe(false);
    expect(db.docs.has('returnActivation/household')).toBe(true);
  } finally { await app.close(); }
});

it('does not clear a report if the shared generation changes on another instance', async () => {
  const db = new FakeFirestore(), signer = new TestSigner(), audience = '/test/return-clear-generation';
  const app = await buildApp({ config: { audience, devMockIdentity: false, devMockAccount: '', roleSeed: 'sam@example.com=parent;kai@example.com=keeper', roleStore: 'memory', scheduleStore: 'firestore', port: 0, webRoot: '', production: false }, verifier: new ProxyJwtVerifier(audience, signer.keys), firestore: db, syntheticReturnCatalog: catalog });
  const headers = (account: string) => ({ [IDENTITY_HEADER]: signer.sign({ account, audience }) });
  try {
    expect((await app.inject({ method: 'POST', url: '/api/pain', headers: headers('kai@example.com'), payload: { id: 'fixture-generation-report', bodyArea: 'knee', date: '2026-01-07' } })).statusCode).toBe(200);
    const reportKey = (await app.inject({ method: 'GET', url: '/api/return/status', headers: headers('sam@example.com') })).json().reportKey;
    await db.runTransaction(async (tx) => { tx.set(db.collection('householdMeta').doc('generation'), { value: 1 }); });
    const result = await app.inject({ method: 'POST', url: '/api/return/clearance', headers: headers('sam@example.com'), payload: { date: '2026-01-08', restDays: 1, professionalSeen: false, keeperView: 'Ready', reportKey, openReportIds: ['fixture-generation-report'] } });
    expect(result.statusCode).toBe(409);
    expect((await app.inject({ method: 'GET', url: '/api/pain/status', headers: headers('kai@example.com') })).json().paused).toBe(true);
  } finally { await app.close(); }
});

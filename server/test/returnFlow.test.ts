import { expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { TestSigner } from '../src/devIdentity.js';
import { IDENTITY_HEADER, ProxyJwtVerifier } from '../src/identity.js';
import { STARTER_SESSION, type SessionTemplate } from '../src/training.js';
import { FakeFirestore } from './fakeFirestore.js';

it('runs only separately approved exact synthetic stages in order through normal start and history routes', async () => {
  const db = new FakeFirestore(), signer = new TestSigner(), audience = '/test/synthetic-return';
  const template = (id: string): SessionTemplate => ({ ...structuredClone(STARTER_SESSION), id, title: id });
  const catalog: [SessionTemplate[], SessionTemplate[], SessionTemplate[]] = [[template('fixture-technique'), template('fixture-technique-other')], [template('fixture-part')], [template('fixture-full')]];
  const boot = () => buildApp({ config: { audience, devMockIdentity: false, devMockAccount: '', roleSeed: 'sam@example.com=parent;kai@example.com=keeper', roleStore: 'memory', scheduleStore: 'firestore', port: 0, webRoot: '', production: false }, verifier: new ProxyJwtVerifier(audience, signer.keys), firestore: db, syntheticReturnCatalog: catalog });
  let app = await boot();
  const headers = (account: string) => ({ [IDENTITY_HEADER]: signer.sign({ account, audience }) });
  const post = (url: string, payload: object, account = 'sam@example.com') => app.inject({ method: 'POST', url, headers: headers(account), payload });
  const get = (url: string, account = 'sam@example.com') => app.inject({ method: 'GET', url, headers: headers(account) });
  const day = new Date().toISOString().slice(0, 10);
  let lastSession: { itemId: string; itemVersion: string } | null = null;
  try {
    for (const request of (await get('/api/approvals/pending')).json().requests) await post(`/api/approvals/${request.id}/approve`, {});
    expect((await post('/api/pain', { id: 'fixture-report-1', bodyArea: 'knee', date: day }, 'kai@example.com')).statusCode).toBe(200);
    const oldReportKey = (await get('/api/return/status')).json().reportKey as string;
    expect((await post('/api/pain', { id: 'fixture-report-prior-2', bodyArea: 'ankle_foot', date: day }, 'kai@example.com')).statusCode).toBe(200);
    expect((await post('/api/return/clearance', { restDays: 2, professionalSeen: false, keeperView: 'Ready', date: day, reportKey: oldReportKey, openReportIds: ['fixture-report-1'] })).statusCode).toBe(409);
    const reportKey = (await get('/api/return/status')).json().reportKey as string;
    expect(reportKey).not.toBe(oldReportKey);
    expect((await post('/api/return/clearance', { restDays: 2, professionalSeen: false, keeperView: 'Ready', date: day, reportKey, openReportIds: ['fixture-report-1'] })).statusCode).toBe(409);
    expect((await post('/api/pain/clear', { date: day })).statusCode).toBe(409);
    expect((await post('/api/return/clearance', { restDays: -1, professionalSeen: false, keeperView: 'Ready', date: day, reportKey, openReportIds: ['fixture-report-1', 'fixture-report-prior-2'] })).statusCode).toBe(409);
    expect((await post('/api/return/clearance', { restDays: 2, professionalSeen: false, keeperView: 'Ready', date: day, reportKey: '0'.repeat(64), openReportIds: ['fixture-report-1', 'fixture-report-prior-2'] })).statusCode).toBe(409);
    expect((await get('/api/pain/status')).json().paused).toBe(true);
    expect((await post('/api/return/clearance', { restDays: 2, professionalSeen: false, keeperView: 'Ready', date: day, reportKey, openReportIds: ['fixture-report-1', 'fixture-report-prior-2'] }, 'kai@example.com')).statusCode).toBe(403);
    expect((await get(`/api/training/today?date=${day}`, 'kai@example.com')).json().today).toBeNull();
    expect((await post('/api/return/clearance', { restDays: 2, professionalSeen: false, keeperView: 'Ready to try', date: day, reportKey, openReportIds: ['fixture-report-1', 'fixture-report-prior-2'] })).statusCode).toBe(200);
    for (const [index, name] of ['technique', 'part-volume', 'plan'].entries()) {
      const status = (await get('/api/return/status')).json();
      expect(status.stage.index).toBe(index);
      expect(status.stage.approved).toBe(false);
      const selected = status.options[index === 0 ? 1 : 0];
      const choice = { draftId: status.draft.id, itemId: selected.itemId, itemVersion: selected.itemVersion };
      if (index === 0) expect((await post('/api/return/stages/part-volume/approve', choice)).statusCode).toBe(409);
      expect((await post(`/api/return/stages/${name}/approve`, choice)).statusCode).toBe(200);
      expect((await get('/api/return/status')).json().stage.itemId).toBe(selected.itemId);
      const session = (await get(`/api/training/today?date=${day}`, 'kai@example.com')).json().today;
      if (index === 2) { expect((await get('/api/return/status')).json().state).toBe('complete'); break; }
      expect(session?.itemId).toBe(selected.itemId);
      lastSession = session;
      if (index === 0) {
        const emptyInstance = 'fixture-empty-instance';
        expect((await post('/api/training/started', { itemId: session.itemId, itemVersion: session.itemVersion, instanceId: emptyInstance, date: day }, 'kai@example.com')).statusCode).toBe(200);
        const empty = { id: 'fixture-empty-record', instanceId: emptyInstance, date: day, itemId: session.itemId, itemVersion: session.itemVersion, outcome: 'done', cards: session.cards.map((card: { id: string; itemVersion: string }) => ({ cardId: card.id, itemVersion: card.itemVersion, setsDone: 0, cues: [] })) };
        expect((await post('/api/history/sessions', empty, 'kai@example.com')).statusCode).toBe(200);
        expect((await get('/api/return/status')).json().stage.index).toBe(0);
      }
      const instanceId = `fixture-instance-${index}`;
      expect((await post('/api/training/started', { itemId: session.itemId, itemVersion: session.itemVersion, instanceId, date: day }, 'kai@example.com')).statusCode).toBe(200);
      const record = { id: `fixture-record-${index}`, instanceId, date: day, itemId: session.itemId, itemVersion: session.itemVersion, outcome: 'done', cards: session.cards.map((card: { id: string; itemVersion: string; dose: { sets: number } }) => ({ cardId: card.id, itemVersion: card.itemVersion, setsDone: card.dose.sets, cues: [] })) };
      expect((await post('/api/history/sessions', record, 'kai@example.com')).statusCode).toBe(200);
      await app.close(); app = await boot();
    }
    let restored: { itemId: string; itemVersion: string } | null = null;
    for (let offset = 0; offset < 7; offset++) {
      const date = new Date(Date.parse(`${day}T12:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
      const result = (await get(`/api/training/today?date=${date}`, 'kai@example.com')).json();
      if (result.today || result.lastApproved) { restored = result.today ?? result.lastApproved; break; }
    }
    expect(restored).not.toBeNull();
    expect((await post('/api/training/started', { itemId: restored!.itemId, itemVersion: restored!.itemVersion, instanceId: 'fixture-weekly-start' }, 'kai@example.com')).statusCode).toBe(200);
    expect((await post('/api/pain', { id: 'fixture-report-2', bodyArea: 'knee', date: day }, 'kai@example.com')).statusCode).toBe(200);
    expect((await post('/api/training/started', { itemId: lastSession!.itemId, itemVersion: lastSession!.itemVersion, instanceId: 'fixture-stale-start', date: day }, 'kai@example.com')).statusCode).toBe(409);
    expect((await get(`/api/training/today?date=${day}`, 'kai@example.com')).json().today).toBeNull();
  } finally { await app.close(); }
});

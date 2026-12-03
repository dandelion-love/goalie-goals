import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import type { Response } from 'light-my-request';
import { buildApp } from '../server/src/app.js';
import { TestSigner } from '../server/src/devIdentity.js';
import { IDENTITY_HEADER, ProxyJwtVerifier } from '../server/src/identity.js';
import { GENERATION_HEADER } from '../server/src/generation.js';
import { FakeFirestore } from '../server/test/fakeFirestore.js';

const keeper = 'keeper@example.com';
const parent = 'parent@example.com';
const audience = '/test/baseline-journey';
const day = 86_400_000;

type Exercise = { id: string; itemVersion: string; dose: { sets: number } };
type Session = { title: string; itemId: string; itemVersion: string; cards: Exercise[] };
type CardLog = { cardId: string; itemVersion: string; setsDone: number; cues: number[] };
type Phase = 'awaiting-approval' | 'first-practice' | 'recent-cutoff' | 'late-sync' | 'restart' | 'reset';
type Get = (url: string, actor?: string) => Promise<Response>;

interface ScenarioOptions {
  boot?: typeof buildApp;
  addActuals?: (card: CardLog, index: number, late: boolean) => Record<string, unknown>;
  inspect?: (phase: Phase, get: Get, firstId: string) => Promise<void>;
}

export async function verifyBaselineJourney({ boot = buildApp, addActuals, inspect }: ScenarioOptions = {}) {
  const signer = new TestSigner();
  const db = new FakeFirestore();
  const firstDay = new Date('2026-10-05T12:00:00Z'); // Monday, the first starter theme.
  const firstId = 'baseline-example-session-1';
  let serverClock = firstDay;
  let generation = 0;
  const startApp = () => boot({
    config: {
      audience, devMockIdentity: false, devMockAccount: '',
      roleSeed: `${parent}=parent;${keeper}=keeper`, roleStore: 'memory',
      scheduleStore: 'firestore', port: 0, webRoot: '', production: false,
    },
    verifier: new ProxyJwtVerifier(audience, signer.keys),
    firestore: db,
    progressionClock: () => new Date(serverClock),
  });
  let app = await startApp();

  const auth = (account: string, requestGeneration = generation) => ({
    [IDENTITY_HEADER]: signer.sign({ account, audience }),
    [GENERATION_HEADER]: String(requestGeneration),
  });
  const get: Get = (url, account = keeper) => app.inject({ method: 'GET', url, headers: auth(account) });
  const post = (url: string, payload: object, account = keeper, requestGeneration = generation) =>
    app.inject({ method: 'POST', url, headers: auth(account, requestGeneration), payload });
  const history = async () => (await get('/api/history/sessions')).json().sessions as { id: string }[];
  const dateOf = (when: Date) => when.toISOString().slice(0, 10);
  const pause = (phase: Phase) => inspect?.(phase, get, firstId);

  async function savePractice(index: number, when: Date, late = false) {
    if (!late) serverClock = new Date(when);
    const date = dateOf(when);
    const today = await get(`/api/training/today?date=${date}`);
    assert.equal(today.statusCode, 200);
    const session: Session = today.json().today;
    assert.equal(session?.title, 'Strong middle');
    const { itemId, itemVersion } = session;
    const id = `baseline-example-session-${index}`;
    const instanceId = `baseline-example-instance-${index}`;
    const start = await post('/api/training/started', { itemId, itemVersion, instanceId, date, late });
    assert.equal(start.statusCode, 200, start.body);
    const cards = session.cards.map((exercise): CardLog | Record<string, unknown> => {
      const card = { cardId: exercise.id, itemVersion: exercise.itemVersion, setsDone: exercise.dose.sets, cues: [] };
      return { ...card, ...addActuals?.(card, index, late) };
    });
    const payload = { id, instanceId, date, itemId, itemVersion, outcome: 'done', cards };
    const saved = await post('/api/history/sessions', payload);
    assert.equal(saved.statusCode, 200, saved.body);
    return payload;
  }

  try {
    assert.equal((await get(`/api/training/today?date=${dateOf(firstDay)}`)).json().today, null);
    assert.deepEqual(await history(), []);
    await pause('awaiting-approval');

    const pending = (await get('/api/approvals/pending', parent)).json().requests as { id: string }[];
    for (const request of pending) {
      const approved = await post(`/api/approvals/${request.id}/approve`, {}, parent);
      assert.equal(approved.statusCode, 200, approved.body);
    }
    await savePractice(1, firstDay);
    assert.deepEqual((await history()).map(record => record.id), [firstId]);
    await pause('first-practice');

    for (let index = 2; index <= 12; index++) {
      await savePractice(index, new Date(firstDay.getTime() + (index - 1) * 7 * day));
    }
    const recent = await history();
    assert.equal(recent.length, 10);
    assert.equal(recent[0].id, 'baseline-example-session-12');
    assert(!recent.some(record => record.id === firstId));
    await pause('recent-cutoff');

    const earlier = await savePractice(0, new Date(firstDay.getTime() - 7 * day), true);
    assert(!((await history()).some(record => record.id === earlier.id)));
    await pause('late-sync');

    await app.close();
    app = await startApp();
    assert.deepEqual((await history()).map(record => record.id), recent.map(record => record.id));
    await pause('restart');

    const reset = await post('/api/household/reset', { confirm: 'RESET', date: dateOf(serverClock) }, parent);
    assert.equal(reset.statusCode, 200, reset.body);
    generation = Number(reset.headers[GENERATION_HEADER]);
    assert.equal(generation, 1);
    assert.deepEqual(await history(), []);
    const replay = await post('/api/history/sessions', earlier, keeper, 0);
    assert.equal(replay.statusCode, 409);
    assert.equal(replay.json().error, 'stale_generation');
    await pause('reset');
    return { firstId, totalRealRouteSessions: 13, recentLimit: recent.length, preResetReplay: replay.statusCode, currentGeneration: generation };
  } finally {
    await app.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await verifyBaselineJourney()));
}

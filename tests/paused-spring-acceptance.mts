import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { buildApp } from '../server/src/app.js';
import { FirestoreApprovalStore } from '../server/src/approvals.js';
import { FirestoreHistoryStore, type HistoryRecord } from '../server/src/history.js';
import { FakeFirestore } from '../server/test/fakeFirestore.js';
import { cardSnapshot } from '../server/src/training.js';
import { loadContent, defaultContentRoot } from '../server/src/content.js';
import { ownerApprovedSquatVersions } from '../server/src/ownerProgression.js';
import { WeeklyPlan } from '../server/src/weeklyPlan.js';
  const mode = process.argv[2] ?? 'eligible';
  const db = new FakeFirestore();
  const now = new Date('2026-12-02T12:00:00Z'), date = now.toISOString().slice(0, 10);
  const firstPractice = new Date(now.getTime() - 18 * 86400000);
  const dates = [0, 2, 4, 7, 9, 11, 14, 16].map((offset) => new Date(firstPractice.getTime() + offset * 86400000).toISOString().slice(0, 10));
  const store = new FirestoreApprovalStore(db);
  const archive = ownerApprovedSquatVersions(defaultContentRoot());
  const versions = [cardSnapshot(loadContent().cards.get('squat-to-box')!).itemVersion, ...[12, 14, 15].map((reps) => archive.find((entry) => entry.rung === 'squat-to-box' && entry.dose === `2 x ${reps}`)!.itemVersion)];
  for (let n = 0; n < versions.length; n++) await store.create({ id: `synthetic-dose-approved-${n}`, kind: 'exercise', itemId: 'card-squat-to-box', itemVersion: versions[n], content: { title: 'Example', detail: 'Example' }, state: 'approved', createdAt: now, decidedAt: now, decidedBy: 'parent@example.com', reason: null });
  for (let n = 0; n < 3; n++) {
    const from = versions[n], to = versions[n + 1], afterSequence = (n + 1) * 2;
    const key = createHash('sha256').update(`${from}\0${to}`).digest('hex');
    const approvalId = `synthetic-dose-approved-${n + 1}`, guardToken = `synthetic-token-${n}`;
    const ref = db.collection('approvalRequests').doc(approvalId);
    await db.runTransaction(async (tx) => { const snap = await tx.get(ref); tx.set(ref, { ...(snap.data() as object), guardToken }); });
    await db.collection('squatDoseTransitions').doc(key).create({ from, to, afterSequence, decisionSequence: afterSequence, approvalId, approvedAt: now, guardToken });
    await db.collection('squatDoseOffers').doc(`synthetic-dose-approved-${n + 1}`).create({ from, to, afterSequence, expiresAt: now.getTime() + 86400000, proof: { target: { version: from, reps: [10, 12, 14][n] } } });
  }
  const history = new FirestoreHistoryStore(db), ids: string[] = [];
  for (let n = 1; n <= (mode === 'one' ? 7 : 8); n++) {
    const id = `normal-record-${n}`, instanceId = `normal-instance-${n}`;
    const step = Math.floor((n - 1) / 2), reps = [10, 12, 14, 15][step], version = versions[step];
    const row: HistoryRecord = { id, instanceId, date: dates[n - 1], itemId: 'session', itemVersion: 'session-v1', title: 'Spring legs', outcome: 'done', at: now, cards: [{ cardId: 'squat-to-box', itemVersion: version, name: 'Squat to box', setsDone: 2, setsPlanned: 2, dose: { kind: 'reps', reps, perSide: false }, cueIds: [] }] };
    assert(await history.startInstance({ id: instanceId, itemId: row.itemId, itemVersion: row.itemVersion, recordId: null, plannedDate: row.date, startedAt: `${row.date}T12:00:00Z`, cards: [{ cardId: 'squat-to-box', itemVersion: version }] }));
    assert(await history.addBound(row, instanceId));
    ids.push(id);
  }

  const port = Number(process.argv[3] ?? '18855');
  const keeper = 'keeper@example.com', parent = 'parent@example.com';
  let app = await buildApp({config:{audience:'',devMockIdentity:true,devMockAccount:keeper,roleSeed:parent+'=parent;'+keeper+'=keeper',roleStore:'memory',scheduleStore:'firestore',port,webRoot:resolve('web/dist'),production:false},firestore:db,progressionClock:()=>now});
  const call = (method:'GET'|'PUT'|'POST',url:string,account=parent,payload?:object) =>
    app.inject({method,url,headers:{cookie:'dev_as='+encodeURIComponent(account)},payload});
  try {
    for (let n=0;n<ids.length;n++) for (const set of [0,1]) {
      const step=Math.floor(n/2);
      const answer=await call('PUT','/api/history/squat-set',parent,{id:ids[n],version:versions[step],set,actualReps:[10,12,14,15][step],clean:true,previous:null});
      assert.equal(answer.statusCode,200,answer.body);
    }
    const window=await call('GET','/api/history/squat-review-window');
    const orderedRecordIds = window.json().sessions.map((row:{id:string})=>row.id);
    assert.deepEqual(orderedRecordIds.slice(mode === 'one' ? -1 : -2), ids.slice(mode === 'one' ? -1 : -2));
    const qualified = mode === 'one' ? 'one-qualifying' : 'ready-for-parent';
    const attestation=await call('POST','/api/history/squat-attestation',parent,{orderedRecordIds,allDevicesSynced:true,growthClear:true,breakRestartClear:true,stepDownClear:true});
    assert.equal(attestation.json().status,qualified);
    const offer=await call('POST','/api/progression/review-offer',parent,{});
    assert.equal(offer.statusCode,mode==='one'?409:200,offer.body);
    if(mode==='approved'||mode==='held'){
      const answer=await call('POST','/api/progression/review-offer/'+offer.json().id+'/approve',parent,{});
      assert.equal(answer.statusCode,200,answer.body);
    }
    const plan = new WeeklyPlan();
    const nextSpring = Array.from({ length: 8 }, (_, index) =>
      new Date(now.getTime() + index * 86400000).toISOString().slice(0, 10))
      .find((date) => plan.sessionFor(date)?.id === 'spring-legs');
    assert(nextSpring);
    const pending = (await call('GET', '/api/approvals/pending')).json().requests as
      { id: string; kind: string; title: string; detail: string }[];
    const originalPlan = pending.find((request) => request.kind === 'plan' &&
      request.title === 'Session: Spring legs' && request.detail.includes('Squat to box: 2 sets of 15 reps'));
    assert(originalPlan, 'The fixture must separately approve the current ordinary plan');
    const approvedOriginal = await call('POST', '/api/approvals/' + originalPlan.id + '/approve', parent, {});
    assert.equal(approvedOriginal.statusCode, 200, approvedOriginal.body);
    const ordinary = (await call('GET', '/api/training/today?date=' + nextSpring, keeper)).json().today;
    assert(ordinary?.cards.some((card: { id: string; dose: { reps?: number } }) =>
      card.id === 'squat-to-box' && card.dose.reps === 15), 'Keep the approved prior card as the control');
    if (mode === 'held') {
      const answer = await call('POST', '/api/pain', keeper, { id: 'synthetic-pain-01', bodyArea: 'knee', date });
      assert.equal(answer.statusCode, 200, answer.body);
    }
    const evidence=await call('GET','/api/history/squat-evidence',keeper);
    const collection=await call('GET','/api/training/collection',keeper);
    const paused=collection.json().exercises.find((card:{id:string})=>card.id==='squat-to-box-pause');
    assert.equal(Boolean(paused),mode==='approved');
    assert.equal(evidence.json().status,mode==='held'?'held':qualified);
    const options = await call('GET', '/api/training/paused-spring-options?start=' + date, parent);
    assert.equal(options.statusCode, 200, options.body);
    const option = options.json().options.find((entry: { date: string }) => entry.date === nextSpring);
    assert(option, 'expected reviewed upcoming spring option');
    assert.equal((await call('GET', '/api/training/paused-spring-options?start=' + date, keeper)).statusCode, 403);
    assert.equal((await call('POST', '/api/training/paused-spring-proposal', keeper, { date: nextSpring, cardVersion: option.cardVersion, sessionVersion: option.itemVersion })).statusCode, 403);
    assert.equal((await call('POST', '/api/training/paused-spring-proposal', parent, { date: nextSpring, cardVersion: 'stale-version', sessionVersion: option.itemVersion })).statusCode, 409);
    assert.equal((await call('POST', '/api/training/paused-spring-proposal', parent, { date: nextSpring, cardVersion: option.cardVersion, sessionVersion: 'stale-session' })).statusCode, 409);
    const proposed = await call('POST', '/api/training/paused-spring-proposal', parent, { date: nextSpring, cardVersion: option.cardVersion, sessionVersion: option.itemVersion });
    assert.equal(proposed.statusCode, 200, proposed.body);
    assert.equal((await call('GET', '/api/training/today?date=' + nextSpring, keeper)).json().today.itemVersion, ordinary.itemVersion);
    const requestId = proposed.json().requestId;
    await app.close();
    app = await buildApp({config:{audience:'',devMockIdentity:true,devMockAccount:keeper,roleSeed:parent+'=parent;'+keeper+'=keeper',roleStore:'memory',scheduleStore:'firestore',port,webRoot:resolve('web/dist'),production:false},firestore:db,progressionClock:()=>now});
    const decision = await call('GET', '/api/approvals/' + requestId + '/decision-evidence', parent);
    assert.equal(decision.statusCode, 200, decision.body);
    assert(decision.json().cards.some((card: { itemVersion: string }) => card.itemVersion === option.cardVersion));
    assert.equal((await call('POST', '/api/approvals/' + requestId + '/approve', keeper, {})).statusCode, 403);
    assert.equal((await call('POST', '/api/approvals/' + requestId + '/approve', parent, {})).statusCode, 200);
    const updated = (await call('GET', '/api/training/today?date=' + nextSpring, keeper)).json().today;
    assert(updated?.cards.some((card: { id: string; itemVersion: string }) => card.id === 'squat-to-box-pause' && card.itemVersion === option.cardVersion));
    assert.equal(updated.requiresOnlineStart, true);
    assert.equal((await call('POST', '/api/training/started', keeper, { itemId: updated.itemId, itemVersion: updated.itemVersion, date: nextSpring, instanceId: 'synthetic-instance-001', late: true })).statusCode, 409);
    const wrong = new Date(Date.parse(nextSpring + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
    assert.equal((await call('POST', '/api/training/started', keeper, { itemId: updated.itemId, itemVersion: updated.itemVersion, date: wrong, instanceId: 'synthetic-instance-002' })).statusCode, 409);
    await app.close();
    app = await buildApp({config:{audience:'',devMockIdentity:true,devMockAccount:keeper,roleSeed:parent+'=parent;'+keeper+'=keeper',roleStore:'memory',scheduleStore:'firestore',port,webRoot:resolve('web/dist'),production:false},firestore:db,progressionClock:()=>now});
    const afterRestart = (await call('GET', '/api/training/today?date=' + nextSpring, keeper)).json().today;
    assert.equal(afterRestart.itemVersion, updated.itemVersion);
    if (nextSpring === date) {
      const instanceId = 'synthetic-variant-instance';
      const begin = await call('POST', '/api/training/started', keeper, { itemId: updated.itemId, itemVersion: updated.itemVersion, date: nextSpring, instanceId });
      assert.equal(begin.statusCode, 200, begin.body);
      const pain = await call('POST', '/api/pain', keeper, { id: 'synthetic-new-pain-01', bodyArea: 'knee', date });
      assert.equal(pain.statusCode, 200, pain.body);
      assert.equal((await call('POST', '/api/training/paused-spring-proposal', parent, { date: nextSpring, cardVersion: option.cardVersion, sessionVersion: option.itemVersion })).statusCode, 409);
      assert.equal((await call('GET', '/api/training/paused-spring-options?start=' + date, parent)).json().held, true);
      await app.close();
      app = await buildApp({config:{audience:'',devMockIdentity:true,devMockAccount:keeper,roleSeed:parent+'=parent;'+keeper+'=keeper',roleStore:'memory',scheduleStore:'firestore',port,webRoot:resolve('web/dist'),production:false},firestore:db,progressionClock:()=>now});
      const logged = updated.cards.map((card: { id: string; itemVersion: string; dose: { sets: number } }) => ({ cardId: card.id, itemVersion: card.itemVersion, setsDone: card.dose.sets, cues: [], ...(card.id === 'squat-to-box-pause' ? { actualCounts: [{ set: 1, side: 1, value: 8, unit: 'reps' }, { set: 2, side: 1, value: 10, unit: 'reps' }] } : {}) }));
      const saved = await call('POST', '/api/history/sessions', keeper, { id: 'synthetic-variant-record', instanceId, itemId: updated.itemId, itemVersion: updated.itemVersion, date: nextSpring, outcome: 'done', cards: logged });
      assert.equal(saved.statusCode, 200, saved.body);
      const history = (await call('GET', '/api/history/sessions', keeper)).json().sessions;
      const pausedCard = history.find((row: { id: string }) => row.id === 'synthetic-variant-record').cards.find((card: { cardId: string }) => card.cardId === 'squat-to-box-pause');
      assert.deepEqual(pausedCard.actualCounts.map((count: { value: number }) => count.value), [8, 10]);
      assert.equal((await call('GET', '/api/training/today?date=' + nextSpring, keeper)).json().today, null);
      assert.equal((await call('POST', '/api/training/started', keeper, { itemId: updated.itemId, itemVersion: updated.itemVersion, date: nextSpring, instanceId: 'synthetic-variant-instance-two' })).statusCode, 409);
    }
    console.log(JSON.stringify({ date: nextSpring, exactCard: true, separateApproval: true, rejectsLateAndWrongDate: true }));
    await app.close();
  } catch(error) {await app.close();throw error;}

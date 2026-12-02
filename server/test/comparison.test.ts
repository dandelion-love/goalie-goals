import { expect, it } from 'vitest';
import { HistoryService, MemoryHistoryStore, type HistoryRecord } from '../src/history.js';
import type { TrainingService } from '../src/training.js';

it('compares only the same bound version and slot and excludes stopped sessions', async () => {
  const store = new MemoryHistoryStore();
  const history = new HistoryService({ store, training: { cardCues: () => [] } as unknown as TrainingService });
  async function save(n: number, version: string, value: number, outcome: 'done' | 'stopped' = 'done', late = false) {
    const id = `record-000${n}`, instanceId = `instance-000${n}`;
    const record: HistoryRecord = { id, instanceId, date: '2026-01-05', itemId: 'session', itemVersion: 'session-v1', title: 'Practice', outcome, at: new Date('2026-01-05T09:00:00Z'), cards: [{ cardId: 'move', itemVersion: version, name: 'Move', setsDone: 1, setsPlanned: 1, dose: { kind: 'reps', perSide: false, reps: 12 }, cueIds: [], actualCounts: [{ set: 1, side: 1, value, unit: 'reps', enteredBy: 'keeper' }] }] };
    expect(await store.startInstance({ id: instanceId, itemId: record.itemId, itemVersion: record.itemVersion, recordId: null, cards: [{ cardId: 'move', itemVersion: version }] }, late)).toBe(true);
    expect(await store.addBound(record, instanceId)).toBe(true);
  }
  await save(1, 'move-v1', 8);
  await save(2, 'move-v2', 11);
  await save(3, 'move-v1', 10, 'stopped');
  await save(6, 'move-v1', 11);
  await save(4, 'move-v1', 12);
  let result = await history.comparisons();
  const first = result.comparisons.find((c) => c.itemVersion === 'move-v1')!;
  expect(first.state).toBe('comparable');
  expect(first.baseline?.value).toBe(8);
  expect(first.latest?.value).toBe(12);
  expect(first.latest?.session.id).toBe('record-0004');
  expect(result.comparisons.find((c) => c.itemVersion === 'move-v2')?.state).toBe('one-point');
  const scoped = await history.comparisons(undefined, 'move');
  expect(scoped.comparisons.find((c) => c.itemVersion === 'move-v1')?.trend?.points
    .map((point) => [point.sessionId, point.value])).toEqual([
    ['record-0001', 8], ['record-0006', 11], ['record-0004', 12],
  ]);
  expect((await history.comparisons(undefined, 'unrelated')).comparisons).toEqual([]);
  // A legacy same-version session without actuals cannot displace observed results.
  const legacy: HistoryRecord = { id: 'legacy-record-001', date: '2026-01-05', itemId: 'session', itemVersion: 'session-v1', title: 'Practice', outcome: 'done', at: new Date('2026-01-05T10:00:00Z'), cards: [{ cardId: 'move', itemVersion: 'move-v1', name: 'Move', setsDone: 1, setsPlanned: 1, dose: { kind: 'reps', perSide: false, reps: 12 }, cueIds: [] }] };
  expect(await store.add(legacy)).toBe(true);
  expect((await history.comparisons()).comparisons.find((c) => c.itemVersion === 'move-v1')?.state).toBe('comparable');
  await save(5, 'move-v1', 9, 'done', true);
  result = await history.comparisons();
  expect(result.comparisons.find((c) => c.itemVersion === 'move-v1')?.state).toBe('order-unknown');
  expect(result.comparisons.find((c) => c.itemVersion === 'move-v1')?.latest).toBeNull();
  expect((await history.comparisons(undefined, 'move')).comparisons
    .find((c) => c.itemVersion === 'move-v1')?.trend?.points).toEqual([]);
  const weekly = await history.weekly('2026-01-05');
  expect(weekly?.activity).toEqual({ sessions: 7, finished: 6, stopped: 1 });
  expect(weekly?.work.reps).toBe(61);
  expect(weekly?.evidence.unavailableCards).toBe(1);
  expect(await history.weekly('2026-01-06')).toBeNull();
});

it('marks partial count and bilateral timer coverage separately from unavailable evidence', async () => {
  const store = new MemoryHistoryStore();
  const history = new HistoryService({ store, training: { cardCues: () => [] } as unknown as TrainingService });
  const cards: HistoryRecord['cards'] = [
    { cardId: 'count', itemVersion: 'count-v1', name: 'Count', setsDone: 1, setsPlanned: 2, dose: { kind: 'reps', perSide: false, reps: 12 }, cueIds: [], actualCounts: [{ set: 1, side: 1, value: 8, unit: 'reps', enteredBy: 'keeper' }] },
    { cardId: 'hold', itemVersion: 'hold-v1', name: 'Hold', setsDone: 1, setsPlanned: 2, dose: { kind: 'hold', perSide: true, seconds: 20 }, cueIds: [], timerSets: [{ set: 1, side: 1, elapsedSeconds: 20, status: 'completed', source: 'timer' }] },
    { cardId: 'missing', itemVersion: 'missing-v1', name: 'Missing', setsDone: 0, setsPlanned: 2, dose: { kind: 'reps', perSide: false, reps: 12 }, cueIds: [] },
  ];
  const record: HistoryRecord = { id: 'partial-record-001', instanceId: 'partial-instance-001', date: '2026-01-05', itemId: 'session', itemVersion: 'session-v1', title: 'Practice', outcome: 'stopped', at: new Date('2026-01-05T09:00:00Z'), cards };
  expect(await store.startInstance({ id: record.instanceId!, itemId: record.itemId, itemVersion: record.itemVersion, recordId: null, cards: cards.map(({ cardId, itemVersion }) => ({ cardId, itemVersion })) })).toBe(true);
  expect(await store.addBound(record, record.instanceId!)).toBe(true);
  const result = await history.weekly('2026-01-05');
  expect(result?.evidence).toEqual({ completedTimers: 1, earlyTimers: 0, unavailableCards: 1, partialCards: 2 });
  expect(result?.work.reps).toBe(8);
});

it('withholds a card trend after partial counts or an early timer until a complete practice is recorded', async () => {
  const store = new MemoryHistoryStore();
  const history = new HistoryService({ store, training: { cardCues: () => [] } as unknown as TrainingService });
  async function save(index: number, partial: boolean, stopped = false) {
    const id = `trend-session-${index}`, instanceId = `trend-instance-${index}`;
    const sets = [1, 2];
    const cards: HistoryRecord['cards'] = [
      { cardId: 'count', itemVersion: 'count-v1', name: 'Count', setsDone: 2, setsPlanned: 2,
        dose: { kind: 'reps', perSide: false, reps: 12 }, cueIds: [],
        actualCounts: sets.slice(0, partial ? 1 : 2).map((set) => ({ set, side: 1, value: 8 + index, unit: 'reps', enteredBy: 'keeper' })) },
      { cardId: 'hold', itemVersion: 'hold-v1', name: 'Hold', setsDone: 2, setsPlanned: 2,
        dose: { kind: 'hold', perSide: true, seconds: 20 }, cueIds: [], timerSets: sets.flatMap((set) =>
          [1, 2].map((side) => ({ set, side, elapsedSeconds: partial && set === 2 && side === 2 ? 9 : 20,
            status: partial && set === 2 && side === 2 ? 'ended-early' : 'completed', source: 'timer' }))) },
    ];
    const record: HistoryRecord = { id, instanceId, date: '2026-01-05', itemId: 'session', itemVersion: 'session-v1',
      title: 'Practice', outcome: stopped ? 'stopped' : 'done', at: new Date('2026-01-05T09:00:00Z'), cards };
    expect(await store.startInstance({ id: instanceId, itemId: record.itemId, itemVersion: record.itemVersion,
      recordId: null, cards: cards.map(({ cardId, itemVersion }) => ({ cardId, itemVersion })) })).toBe(true);
    expect(await store.addBound(record, instanceId)).toBe(true);
  }
  await save(1, false);
  await save(2, true);
  for (const cardId of ['count', 'hold']) {
    const result = await history.comparisons(undefined, cardId);
    expect(result.comparisons[0]).toMatchObject({ state: 'incomplete-work', latest: null, trend: { points: [] } });
  }
  await save(3, false);
  for (const cardId of ['count', 'hold']) {
    const result = await history.comparisons(undefined, cardId);
    expect(result.comparisons[0].state).toBe('comparable');
    expect(result.comparisons[0].trend?.points.map((point) => point.sessionId)).toEqual(['trend-session-1', 'trend-session-3']);
  }
  await save(4, false, true);
  for (const cardId of ['count', 'hold']) {
    const result = await history.comparisons(undefined, cardId);
    expect(result.comparisons[0]).toMatchObject({ state: 'incomplete-work', latest: null, trend: { points: [] } });
  }
});

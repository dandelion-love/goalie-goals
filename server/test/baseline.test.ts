import { describe, expect, it } from 'vitest';
import { FirestoreHistoryStore, MemoryHistoryStore, type HistoryRecord, type HistoryStore } from '../src/history.js';
import { FakeFirestore } from './fakeFirestore.js';

const record = (id: string, instanceId: string, counts: { set: number; side: number; value: number; unit: 'reps'; enteredBy: 'keeper' }[]): HistoryRecord => ({
  id, instanceId, date: '2026-01-05', itemId: 'session', itemVersion: 'session-v1', title: 'Practice', outcome: 'done', at: new Date('2026-01-05T09:00:00Z'),
  cards: [{ cardId: 'move', itemVersion: 'move-v1', name: 'Move', setsDone: 1, setsPlanned: 1, dose: { kind: 'reps', perSide: true, reps: 12 }, cueIds: [], actualCounts: counts }],
});
const count = (side: number, value: number) => ({ set: 1, side, value, unit: 'reps' as const, enteredBy: 'keeper' as const });

describe.each(['memory', 'firestore'] as const)('starting reference slots in %s', (kind) => {
  it('keeps side 1 while a later observation supplies side 2, then removes both on reset', async () => {
    const store: HistoryStore = kind === 'memory' ? new MemoryHistoryStore() : new FirestoreHistoryStore(new FakeFirestore());
    const first = record('record-one-001', 'instance-one', [count(1, 8)]);
    const next = record('record-two-002', 'instance-two', [count(1, 12), count(2, 10)]);
    for (const r of [first, next]) {
      expect(await store.startInstance({ id: r.instanceId!, itemId: r.itemId, itemVersion: r.itemVersion, recordId: null, cards: [{ cardId: 'move', itemVersion: 'move-v1' }] })).toBe(true);
      expect(await store.addBound(r, r.instanceId!)).toBe(true);
    }
    expect(await store.addBound(first, first.instanceId!)).toBe(true);
    const pins = await store.baselinePins();
    expect(pins.find((pin) => pin.side === 1)?.recordId).toBe('record-one-001');
    expect(pins.find((pin) => pin.side === 2)?.recordId).toBe('record-two-002');
    expect(pins).toHaveLength(2);
    await store.deleteAll();
    expect(await store.baselinePins()).toEqual([]);
  });
});

import { expect, it } from 'vitest';
import { FirestorePainStore, type PainReport } from '../src/pain.js';
import { FirestoreReturnDraftStore, type ReturnDraftInput } from '../src/returnDraft.js';
import { FakeFirestore } from './fakeFirestore.js';
const proposal: ReturnDraftInput = { restDays: 2, professionalSeen: false, keeperView: 'Ready to try', stages: [
  { kind: 'technique', itemId: 'technique', itemVersion: 'v1' },
  { kind: 'part-volume', itemId: 'partial', itemVersion: 'v1' },
  { kind: 'plan', itemId: 'plan', itemVersion: 'v1' },
] };
function report(id: string): PainReport {
  return { id, bodyArea: 'knee', note: null, date: '2026-01-01', at: new Date('2026-01-01T12:00:00Z'), reportedBy: 'keeper', clearedAt: null, clearedOn: null, mistakeAt: null, mistakeId: null };
}
it('persists a parent draft, rejects a keeper, and invalidates it after any later report and clear', async () => {
  const db = new FakeFirestore(), pain = new FirestorePainStore(db), drafts = new FirestoreReturnDraftStore(db);
  await pain.create(report('report-1'));
  expect(await drafts.save('parent', proposal)).toBeNull();
  await pain.clearOpen(new Date('2026-01-02T12:00:00Z'), '2026-01-02');
  expect(await drafts.save('keeper', proposal)).toBeNull();
  const saved = await drafts.save('parent', proposal);
  expect(saved).not.toBeNull();
  expect(await new FirestoreReturnDraftStore(db).current()).toEqual(saved);
  await pain.create(report('report-2'));
  expect(await drafts.current()).toBeNull();
  await pain.clearOpen(new Date('2026-01-03T12:00:00Z'), '2026-01-03');
  expect(await drafts.current()).toBeNull();
  expect(await drafts.save('parent', proposal)).not.toBeNull();
});
it('rejects missing clearance details or reordered stages without replacing a saved draft', async () => {
  const db = new FakeFirestore(), pain = new FirestorePainStore(db), drafts = new FirestoreReturnDraftStore(db);
  await pain.create(report('report-1'));
  await pain.clearOpen(new Date('2026-01-02T12:00:00Z'), '2026-01-02');
  const saved = await drafts.save('parent', proposal);
  expect(await drafts.save('parent', { ...proposal, keeperView: ' ' })).toBeNull();
  expect(await drafts.save('parent', { ...proposal, stages: [proposal.stages[1], proposal.stages[0], proposal.stages[2]] })).toBeNull();
  expect(await drafts.current()).toEqual(saved);
  await drafts.deleteAll();
  expect(await drafts.current()).toBeNull();
});

it('requires a distinct parent decision and verified completion for each preceding stage', async () => {
  const db = new FakeFirestore(), pain = new FirestorePainStore(db), drafts = new FirestoreReturnDraftStore(db);
  await pain.create(report('report-1'));
  await pain.clearOpen(new Date('2026-01-02T12:00:00Z'), '2026-01-02');
  const draft = (await drafts.save('parent', proposal))!;
  const yes = async () => true, no = async () => false;
  expect(await drafts.decide('keeper', draft.id, 0, yes)).toBe(false);
  expect(await drafts.decide('parent', draft.id, 1, yes)).toBe(false);
  expect(await drafts.decide('parent', draft.id, 0, no)).toBe(false);
  expect(await drafts.decide('parent', draft.id, 0, yes)).toBe(true);
  expect(await drafts.complete('parent', draft.id, 0, 'record-001', yes)).toBe(false);
  expect(await drafts.complete('keeper', draft.id, 0, 'record-001', no)).toBe(false);
  expect(await drafts.decide('parent', draft.id, 1, yes)).toBe(false);
  expect(await drafts.complete('keeper', draft.id, 0, 'record-001', yes)).toBe(true);
  expect(await drafts.decide('parent', draft.id, 1, yes)).toBe(true);
  expect(await drafts.complete('keeper', draft.id, 1, 'record-002', yes)).toBe(true);
  expect(await drafts.decide('parent', draft.id, 2, yes)).toBe(true);
  expect((await new FirestoreReturnDraftStore(db).current())?.decisions).toEqual([
    { approved: true, evidenceId: 'record-001' }, { approved: true, evidenceId: 'record-002' }, { approved: true, evidenceId: null },
  ]);
  await pain.create(report('report-2'));
  expect(await drafts.current()).toBeNull();
  expect(await drafts.decide('parent', draft.id, 2, yes)).toBe(false);
});

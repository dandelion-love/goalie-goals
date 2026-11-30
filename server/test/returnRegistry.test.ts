import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ApprovalService, MemoryApprovalStore, RenewableAuditLog } from '../src/approvals.js';
import { loadContent, defaultContentRoot } from '../src/content.js';
import { InAppNotifier } from '../src/notifier.js';
import { loadReviewedReturnRegistry, verifyReturnRegistry } from '../src/returnRegistry.js';
import { TrainingService } from '../src/training.js';

it('keeps candidate, missing-pin and changed content out of the reviewed registry', () => {
  const content = loadContent();
  const training = new TrainingService({ content, approvals: new ApprovalService({ store: new MemoryApprovalStore(), audit: new RenewableAuditLog(), notifier: new InAppNotifier() }) });
  const original = readFileSync(`${defaultContentRoot()}/return-options/candidate.json`, 'utf8');
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  expect(verifyReturnRegistry(original, hash(original), training).catalog.flat()).toEqual([]);
  const approved = JSON.stringify({ ...JSON.parse(original), review: 'approved' });
  expect(verifyReturnRegistry(approved, null, training).catalog.flat()).toEqual([]);
  const verified = verifyReturnRegistry(approved, hash(approved), training);
  expect(verified.ready).toBe(true);
  expect(verified.catalog.map((list) => list.length)).toEqual([1, 1, 1]);
  expect(verified.eligible(0, verified.catalog[0][0])).toBe(true);
  const incomplete = JSON.stringify({ ...JSON.parse(approved), options: JSON.parse(approved).options.slice(0, 2) });
  expect(verifyReturnRegistry(incomplete, hash(incomplete), training).ready).toBe(false);
  const source = content.cards.get('set-position')!;
  const cards = new Map(content.cards);
  cards.set('set-position', { ...source, contentHash: 'changed' });
  training.setContent({ ...content, cards });
  expect(verified.eligible(0, verified.catalog[0][0])).toBe(false);
  expect(verifyReturnRegistry(approved, hash(approved), training).catalog.flat()).toEqual([]);
});

it('pins the owner-approved exact packet without activating production return', () => {
  const training = new TrainingService({ content: loadContent(), approvals: new ApprovalService({ store: new MemoryApprovalStore(), audit: new RenewableAuditLog(), notifier: new InAppNotifier() }) });
  const original = JSON.parse(readFileSync(`${defaultContentRoot()}/return-options/candidate.json`, 'utf8'));
  const text = readFileSync(`${defaultContentRoot()}/return-options/reviewed.json`, 'utf8');
  expect(JSON.parse(text)).toEqual({ ...original, review: 'approved' });
  const pin = '0968185a9c7574a362a1cd183c2435479f829740100dbabc6f0babe09cfbd6df';
  expect(createHash('sha256').update(text).digest('hex')).toBe(pin);
  expect(verifyReturnRegistry(text, pin, training).ready).toBe(true);
  expect(loadReviewedReturnRegistry(defaultContentRoot(), training).ready).toBe(false);
});

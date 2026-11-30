// A reviewed registry must be pinned here after independent content review and an owner
// decision. The candidate packet is not an authorization and is never loaded by default.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SessionTemplate, TrainingService } from './training.js';
import type { SyntheticReturnCatalog } from './returnFlow.js';

const OWNER_APPROVED_REGISTRY_SHA256: string | null = '0968185a9c7574a362a1cd183c2435479f829740100dbabc6f0babe09cfbd6df';
// Enabling also needs a reviewed rollout, rollback and legacy-clearance decision.
const ACTIVATION_ROLLOUT_APPROVED = false;
const stages = ['technique', 'part-volume', 'plan'] as const;
type Pinned = { stage: typeof stages[number]; template: SessionTemplate; itemId: string; itemVersion: string; cards: { id: string; itemVersion: string; dose: unknown }[] };
export type ReviewedReturnRegistry = { ready: boolean; catalog: SyntheticReturnCatalog; eligible: (index: number, template: SessionTemplate) => boolean };
const empty = (): ReviewedReturnRegistry => ({ ready: false, catalog: [[], [], []], eligible: () => false });

/** A matching hash is necessary, but the production caller supplies only an owner-approved pin. */
export function verifyReturnRegistry(text: string, ownerPin: string | null, training: TrainingService): ReviewedReturnRegistry {
  if (!ownerPin || !/^[a-f0-9]{64}$/.test(ownerPin) || createHash('sha256').update(text).digest('hex') !== ownerPin) return empty();
  try {
    const data = JSON.parse(text) as { format?: unknown; review?: unknown; options?: unknown };
    if (data.format !== 1 || data.review !== 'approved' || !Array.isArray(data.options)) return empty();
    const entries = data.options as Pinned[];
    if (entries.some((entry) => !entry || !stages.includes(entry.stage) || !entry.template || typeof entry.itemId !== 'string' || typeof entry.itemVersion !== 'string' || !Array.isArray(entry.cards))) return empty();
    const same = (entry: Pinned) => {
      const snapshot = training.currentSession(entry.template);
      return !!snapshot && snapshot.itemId === entry.itemId && snapshot.itemVersion === entry.itemVersion && JSON.stringify(snapshot.cards.map((card) => ({ id: card.source.card.id, itemVersion: card.itemVersion, dose: card.source.card.dose }))) === JSON.stringify(entry.cards);
    };
    if (entries.some((entry) => !same(entry))) return empty();
    const seen = new Set<string>();
    for (const e of entries) { const key = `${e.stage}:${e.itemId}@${e.itemVersion}`; if (seen.has(key)) return empty(); seen.add(key); }
    const catalog = stages.map((stage) => entries.filter((entry) => entry.stage === stage).map((entry) => structuredClone(entry.template))) as SyntheticReturnCatalog;
    if (catalog.some((options) => !options.length)) return empty();
    return { ready: true, catalog, eligible: (index, template) => entries.some((entry) => entry.stage === stages[index] && entry.template.id === template.id && JSON.stringify(entry.template) === JSON.stringify(template) && same(entry)) };
  } catch { return empty(); }
}

export function loadReviewedReturnRegistry(contentRoot: string, training: TrainingService): ReviewedReturnRegistry {
  if (!OWNER_APPROVED_REGISTRY_SHA256 || !ACTIVATION_ROLLOUT_APPROVED) return empty();
  try { return verifyReturnRegistry(readFileSync(resolve(contentRoot, 'return-options', 'reviewed.json'), 'utf8'), OWNER_APPROVED_REGISTRY_SHA256, training); }
  catch { return empty(); }
}

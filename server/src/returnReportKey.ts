import { createHash } from 'node:crypto';
import { asObject, type FsSnap } from './firestoreDb.js';
import { painData, readPainReport } from './pain.js';

/** Opaque snapshot key: changing, adding or clearing any report invalidates a review form. */
export function reportSetKey(snap: FsSnap): string | null {
  if (!snap.exists) return null;
  const raw = asObject(snap.data())?.reports;
  if (!Array.isArray(raw) || !raw.length) return null;
  const parsed = raw.map(readPainReport);
  if (parsed.some((r) => !r) || new Set(parsed.map((r) => r!.id)).size !== parsed.length) return null;
  const canonical = parsed.map((r) => painData(r!)).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

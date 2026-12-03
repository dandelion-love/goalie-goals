import { asObject, type FsDb, type FsTx } from './firestoreDb.js';
import { PAIN_COLLECTION, PAIN_DOC, readPainReport } from './pain.js';
import { reportSetKey } from './returnReportKey.js';
import { GENERATION_COLLECTION, GENERATION_DOC } from './generation.js';

/** Monotonic capability marker: a rollback must not silently restore legacy clearance. */
export class ReturnActivation {
  constructor(private readonly db: FsDb) {}
  private ref() { return this.db.collection('returnActivation').doc('household'); }
  async isActive(): Promise<boolean> { return (await this.ref().get()).exists; }
  async isActiveIn(tx: FsTx): Promise<boolean> { return (await tx.get(this.ref())).exists; }
  async activate(): Promise<void> {
    const ref = this.ref();
    await this.db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).exists) return;
      const pain = await tx.get(this.db.collection(PAIN_COLLECTION).doc(PAIN_DOC));
      const generation = await tx.get(this.db.collection(GENERATION_COLLECTION).doc(GENERATION_DOC));
      const storedGeneration = generation.exists ? asObject(generation.data())?.value : 0;
      if (typeof storedGeneration !== 'number' || !Number.isSafeInteger(storedGeneration) || storedGeneration < 0) throw new Error('Invalid household generation');
      const raw = asObject(pain.data())?.reports;
      const reports = Array.isArray(raw) ? raw.map(readPainReport) : [];
      const preActivationReportKey = reports.length > 0 && reports.every((r) => !!r?.clearedAt) ? reportSetKey(pain) : null;
      tx.create(ref, { version: 1, activatedAt: new Date().toISOString(), preActivationReportKey, preActivationGeneration: storedGeneration });
    });
  }
}

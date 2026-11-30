import type { FsDb, FsTx } from './firestoreDb.js';

/** Monotonic capability marker: a rollback must not silently restore legacy clearance. */
export class ReturnActivation {
  constructor(private readonly db: FsDb) {}
  private ref() { return this.db.collection('returnActivation').doc('household'); }
  async isActive(): Promise<boolean> { return (await this.ref().get()).exists; }
  async isActiveIn(tx: FsTx): Promise<boolean> { return (await tx.get(this.ref())).exists; }
  async activate(): Promise<void> {
    const ref = this.ref();
    await this.db.runTransaction(async (tx) => {
      if (!(await tx.get(ref)).exists) tx.create(ref, { version: 1 });
    });
  }
}

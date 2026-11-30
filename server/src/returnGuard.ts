// Guard-only compatibility with the durable return markers. No activation is performed here.
import { asObject, type FsDb, type FsTx } from './firestoreDb.js';
import { PAIN_COLLECTION, PAIN_DOC, painData, readPainReport, type PainReport } from './pain.js';

export class ReturnGuard {
  constructor(private readonly db: FsDb) {}
  async blockedIn(tx: FsTx): Promise<boolean> {
    const marker = await tx.get(this.db.collection('returnActivation').doc('household'));
    const draft = await tx.get(this.db.collection('returnDraft').doc('household'));
    return marker.exists || draft.exists;
  }
  async blocked(): Promise<boolean> {
    return this.db.runTransaction((tx) => this.blockedIn(tx));
  }
  async clearLegacy(at: Date, on: string): Promise<PainReport[]> {
    return this.db.runTransaction(async (tx) => {
      if (await this.blockedIn(tx)) return [];
      const ref = this.db.collection(PAIN_COLLECTION).doc(PAIN_DOC);
      const snap = await tx.get(ref);
      const raw = asObject(snap.data())?.reports;
      if (!Array.isArray(raw)) return [];
      const parsed = raw.map(readPainReport);
      if (parsed.some((r) => !r)) return [];
      const reports = parsed as PainReport[];
      const cleared = reports.filter((r) => !r.clearedAt).map((r) => ({ ...r, clearedAt: new Date(at), clearedOn: on }));
      if (cleared.length) tx.set(ref, { reports: reports.map((r) => painData(r.clearedAt ? r : { ...r, clearedAt: new Date(at), clearedOn: on })) });
      return cleared;
    });
  }
}

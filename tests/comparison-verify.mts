import assert from 'node:assert/strict';
import { verifyBaselineJourney } from './baseline-journey.fixture.mjs';
const result = await verifyBaselineJourney({
  addActuals: (card, index) => card.cardId === 'glute-bridge' ? { actualCounts: [ { set: 1, side: 1, value: index === 1 ? 8 : 12, unit: 'reps' } ] } : {},
  inspect: async (phase, get, firstId) => {
    if (phase === 'first-practice' || phase === 'reset') {
      const weekly = await get('/api/history/weekly?start=2026-10-05');
      assert.equal(weekly.statusCode, 200);
      assert.equal(weekly.json().activity.sessions, phase === 'reset' ? 0 : 1);
      assert.equal(weekly.json().work.reps, phase === 'reset' ? 0 : 8);
    }
    const response = await get('/api/history/comparisons'); assert.equal(response.statusCode, 200);
    const list = response.json().comparisons as { cardId: string; state: string; baseline: { value: number; session: { id: string } } | null; latest: { value: number; session: { id: string } } | null }[];
    const bridge = list.find((entry) => entry.cardId === 'glute-bridge');
    if (phase === 'awaiting-approval' || phase === 'reset') { assert.equal(bridge, undefined); return; }
    assert.equal(bridge?.baseline?.value, 8); assert.equal(bridge?.baseline?.session.id, firstId);
    if (phase === 'first-practice') assert.equal(bridge?.state, 'one-point');
    if (phase === 'recent-cutoff') { assert.equal(bridge?.state, 'comparable'); assert.equal(bridge?.latest?.value, 12); assert.equal(bridge?.latest?.session.id, 'baseline-example-session-12'); }
    if (phase === 'late-sync' || phase === 'restart') { assert.equal(bridge?.state, 'order-unknown'); assert.equal(bridge?.latest, null); }
  },
});
console.log(JSON.stringify(result));

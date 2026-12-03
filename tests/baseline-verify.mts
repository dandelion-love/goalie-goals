import assert from 'node:assert/strict';
import { verifyBaselineJourney } from './baseline-journey.fixture.mjs';
const results = await verifyBaselineJourney({
 addActuals: (card, index) => card.cardId === 'glute-bridge' ? { actualCounts: [ {set: 1, side: 1, value: index === 1 ? 8 : 12, unit: 'reps'}, {set: 2, side: 1, value: 12, unit: 'reps'} ] } : card.cardId === 'plank' ? { timerSets: [1, 2].map(set => ({set, side: 1, elapsedSeconds: index === 1 ? 0 : 20, status: index === 1 ? 'ended-early' : 'completed'})) } : {},
 inspect: async (phase, get, firstId) => {
  const response = await get('/api/history/baselines'); assert.equal(response.statusCode, 200);
  const pins = response.json().baselines as { cardId: string; recordId: string; itemVersion: string; sourceSession: { id: string; cards: { cardId: string; itemVersion?: string }[] } | null }[];
  if (phase === 'awaiting-approval' || phase === 'reset') { assert.deepEqual(pins, []); return; }
  const bridge = pins.find(p => p.cardId === 'glute-bridge'); assert.equal(bridge?.recordId, firstId); assert.equal(bridge?.sourceSession?.id, firstId); assert.equal(bridge?.sourceSession?.cards.find(c => c.cardId === 'glute-bridge')?.itemVersion, bridge?.itemVersion);
  const plank = pins.find(p => p.cardId === 'plank');
  if (phase === 'first-practice') assert.equal(plank, undefined);
  else assert.equal(plank?.recordId, 'baseline-example-session-2');
 }
});
console.log(JSON.stringify(results));

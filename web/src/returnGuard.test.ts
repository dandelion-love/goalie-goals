import { expect, it } from 'vitest';
import { fetchToday } from './training';
import { LocalOfflineStore } from './offline';

it('replaces cached session data with a held response, even if stale fields are present', async () => {
  const storage = new LocalOfflineStore(null);
  const stale = { itemId: 'fixture', itemVersion: 'v1', warmUp: [], cards: [] };
  const date = '2026-01-07';
  const fetchImpl = (async () => new Response(JSON.stringify({ date, planned: true, paused: false, returnPending: true, today: stale, lastApproved: stale }), { status: 200 })) as typeof fetch;
  const held = await fetchToday(fetchImpl, new Date('2026-01-07T12:00:00Z'));
  expect(held.today).toBeNull();
  expect(held.lastApproved).toBeNull();
  storage.writeToday(held);
  expect(storage.readToday(date)).toMatchObject({ returnPending: true, today: null, lastApproved: null });
});

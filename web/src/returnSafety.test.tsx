import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { TodayPanel } from './LessonPath';
import { LocalOfflineStore } from './offline';
import { fetchToday } from './training';
import { ParentReturnInbox } from './ParentReturnInbox';

afterEach(() => { cleanup(); localStorage.clear(); });
it('replaces a saved full session with the return hold after syncing', async () => {
  const date = new Date(2026, 0, 7, 12);
  const full = { itemId: 'session-example', itemVersion: 'v1', title: 'Example', minutes: 5, warmUp: [], cards: [], coolDown: [] };
  const cache = new LocalOfflineStore();
  cache.writeToday({ date: '2026-01-07', planned: true, today: full, lastApproved: null, waiting: 0, paused: false });
  const fetcher = (async () => new Response(JSON.stringify({ date: '2026-01-07', planned: true, paused: false, returnPending: true, today: full, lastApproved: full }), { status: 200 })) as typeof fetch;
  const result = await fetchToday(fetcher, date);
  expect(result.today).toBeNull();
  expect(result.lastApproved).toBeNull();
  render(<TodayPanel fetchImpl={fetcher} cache={cache} now={() => date} onStart={() => { throw new Error('must not start'); }} />);
  expect(await screen.findByText('A return plan is needed before training. Rest today.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Start session' })).toBeNull();
  expect(new LocalOfflineStore().readToday('2026-01-07')).toMatchObject({ returnPending: true, today: null, lastApproved: null });
});

it('does not offer legacy clearance when staged return is unavailable after activation', async () => {
  const fetcher = (async () => new Response('{}', { status: 503 })) as typeof fetch;
  render(<ParentReturnInbox fetchImpl={fetcher} paused openReportIds={['fixture-report']} refresh={0} pauseItem={(allowClear) => <button disabled={!allowClear}>Clear pause</button>} />);
  expect(await screen.findByText('Training is temporarily unavailable. Please try again later.')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Clear pause' }) as HTMLButtonElement).disabled).toBe(true);
});

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TodayPanel } from './LessonPath';
import { MemoryOfflineStore } from './offline';
import { demoSession, todayWith } from './session.fixture';

afterEach(cleanup);
it.each([true, false])('only requires reconnection for online-only sessions (online-only=%s)', async (requiresOnlineStart) => {
  const session = demoSession({ requiresOnlineStart });
  const today = todayWith({ today: session });
  const cache = new MemoryOfflineStore('keeper', today);
  let connected = false;
  const fetchImpl = (async () => connected ? new Response(JSON.stringify(today)) : Promise.reject(new Error('offline'))) as typeof fetch;
  render(<TodayPanel fetchImpl={fetchImpl} cache={cache} now={() => new Date(2026, 0, 5, 9)} onStart={vi.fn()} />);
  await screen.findByText('Saved on this device.');
  expect((screen.getByRole('button', { name: 'Start session' }) as HTMLButtonElement).disabled).toBe(requiresOnlineStart);
  if (requiresOnlineStart) {
    expect(screen.getByText('Reconnect to start this approved session.')).toBeTruthy();
    connected = true;
    fireEvent.click(screen.getByRole('button', { name: 'Retry connection' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Start session' }) as HTMLButtonElement).disabled).toBe(false));
  }
});

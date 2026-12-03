import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PausedSpringProposal } from './PausedSpringProposal';

afterEach(cleanup);
it('requires a selected exact session and sends it for a separate approval', async () => {
  const done = vi.fn();
  const calls: { url: string; body: unknown }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); calls.push({ url, body: init?.body });
    return new Response(JSON.stringify(url.includes('options') ? { options: [{ date: '2026-12-02', cardVersion: 'exact-v1', itemVersion: 'session-v1', content: { detail: 'Warm-up, paused squat, cool-down.' }, cards: [{ id: 'squat-to-box-pause', name: 'Paused box squat', itemVersion: 'exact-v1', doseText: '2 sets of 10 reps' }] }] } : { requestId: 'request-1', state: 'pending' }));
  }) as typeof fetch;
  render(<PausedSpringProposal fetchImpl={fetchImpl} onSaved={done} />);
  const select = await screen.findByLabelText('Upcoming Spring legs');
  expect(screen.queryByRole('button', { name: 'Send session for approval' })).toBeNull();
  fireEvent.change(select, { target: { value: '2026-12-02' } });
  expect(screen.getByText('Paused box squat: 2 sets of 10 reps.')).toBeTruthy();
  expect(screen.getByText(/separate session approval request/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Send session for approval' }));
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(JSON.parse(String(calls.find((call) => call.url.endsWith('/paused-spring-proposal'))?.body))).toEqual({ date: '2026-12-02', cardVersion: 'exact-v1', sessionVersion: 'session-v1' });
});

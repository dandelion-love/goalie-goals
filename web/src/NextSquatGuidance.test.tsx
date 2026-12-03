import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextSquatGuidance } from './NextSquatGuidance';

afterEach(cleanup);
const source = (id: string, date: string) => ({ id, date, title: 'Practice' });
const card = { id: 'squat-to-box-pause', itemVersion: 'v1', name: 'Paused box squat', why: 'Example', setup: [], cautions: [], figureUrl: '/api/training/cards/v1', needs: null, dossier: null };
function api(status: string, sources: ReturnType<typeof source>[], approved: boolean): typeof fetch {
  return (async (input: RequestInfo | URL) => new Response(JSON.stringify(String(input).includes('squat-evidence') ? { status, sources } : { exercises: approved ? [card] : [] }))) as typeof fetch;
}
it('distinguishes qualifying evidence from separate parent approval', async () => {
  render(<NextSquatGuidance fetchImpl={api('ready-for-parent', [source('one', '2026-01-01'), source('two', '2026-01-03')], false)} />);
  expect(await screen.findByText('Two qualifying squat sessions are recorded for parent review.')).toBeTruthy();
  expect(screen.getByText('2026-01-01: Practice')).toBeTruthy();
  expect(screen.getByText(/Paused box squat is not available/)).toBeTruthy();
});
it('does not claim qualifying evidence without verified source sessions', async () => {
  render(<NextSquatGuidance fetchImpl={api('one-qualifying', [], true)} />);
  expect(await screen.findByText('Paused box squat is approved and available in the progression library.')).toBeTruthy();
  expect(screen.queryByText('One qualifying squat session is recorded.')).toBeNull();
  expect(screen.getByText(/Qualifying squat evidence is incomplete/)).toBeTruthy();
});
it('keeps a hold above any approval', async () => {
  render(<NextSquatGuidance fetchImpl={api('held', [], true)} />);
  expect(await screen.findByText(/Progression is on hold/)).toBeTruthy();
  expect(screen.queryByText(/available in the progression library/)).toBeNull();
});

it('respects a locally known hold even before the server response catches up', async () => {
  render(<NextSquatGuidance held fetchImpl={api('ready-for-parent', [source('one', '2026-01-01'), source('two', '2026-01-03')], true)} />);
  expect(await screen.findByText(/Progression is on hold/)).toBeTruthy();
  expect(screen.queryByText(/available in the progression library/)).toBeNull();
});

it('cites the single qualifying session while the next card remains unavailable', async () => {
  render(<NextSquatGuidance fetchImpl={api('one-qualifying', [source('one', '2026-01-01')], false)} />);
  expect(await screen.findByText('One qualifying squat session is recorded.')).toBeTruthy();
  expect(screen.getByText('2026-01-01: Practice')).toBeTruthy();
  expect(screen.getByText(/Paused box squat is not available/)).toBeTruthy();
});

it('opens the cited source session on demand', async () => {
  const session = { id: 'record-0001', date: '2026-01-01', title: 'Practice', outcome: 'done', setsDone: 1, setsPlanned: 1, goodCount: 0, cards: [] };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    return new Response(JSON.stringify(url.includes('squat-evidence') ? { status: 'one-qualifying', sources: [source('record-0001', '2026-01-01')] } : url.includes('/sessions/') ? { session } : { exercises: [] }));
  }) as typeof fetch;
  render(<NextSquatGuidance compact fetchImpl={fetchImpl} />);
  expect(await screen.findByText('One qualifying session')).toBeTruthy();
  screen.getByRole('button', { name: 'Details' }).click();
  (await screen.findByRole('button', { name: '2026-01-01: Practice' })).click();
  expect(await screen.findByText(/Jan 1: Practice, Done/)).toBeTruthy();
});

it('opens only a separately approved next card', async () => {
  const open = vi.fn();
  render(<NextSquatGuidance compact onOpenNext={open} fetchImpl={api('ready-for-parent', [source('one', '2026-01-01'), source('two', '2026-01-03')], true)} />);
  expect(await screen.findByText('Paused box squat unlocked')).toBeTruthy();
  screen.getByRole('button', { name: 'Details' }).click();
  (await screen.findByRole('button', { name: 'Open approved paused box squat' })).click();
  expect(open).toHaveBeenCalledOnce();
});

it('does not replace the selected source when an older request arrives later', async () => {
  const pending = new Map<string, (response: Response) => void>();
  const fetchImpl = ((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('squat-evidence')) return Promise.resolve(new Response(JSON.stringify({ status: 'ready-for-parent', sources: [source('record-one', '2026-01-01'), source('record-two', '2026-01-03')] })));
    if (url.includes('/sessions/')) return new Promise<Response>((resolve) => pending.set(url, resolve));
    return Promise.resolve(new Response(JSON.stringify({ exercises: [] })));
  }) as typeof fetch;
  render(<NextSquatGuidance compact fetchImpl={fetchImpl} />);
  expect(await screen.findByText('Ready for parent review')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Details' }));
  fireEvent.click(await screen.findByRole('button', { name: '2026-01-01: Practice' }));
  fireEvent.click(screen.getByRole('button', { name: '2026-01-03: Practice' }));
  const result = (id: string, date: string) => new Response(JSON.stringify({ session: { id, date, title: 'Practice', outcome: 'done', setsDone: 1, setsPlanned: 1, goodCount: 0, cards: [] } }));
  await act(async () => { pending.get('/api/history/sessions/record-two')!(result('record-two', '2026-01-03')); });
  expect(await screen.findByText(/Jan 3: Practice, Done/)).toBeTruthy();
  await act(async () => { pending.get('/api/history/sessions/record-one')!(result('record-one', '2026-01-01')); });
  expect(screen.queryByText(/Jan 1: Practice, Done/)).toBeNull();
});

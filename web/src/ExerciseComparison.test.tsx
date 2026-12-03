import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ExerciseComparison } from './ExerciseComparison';
import type { CollectionExercise } from './CardCollection';
import type { HistorySession } from './history';

afterEach(cleanup);
it('shows the net change, preserves the middle practice and opens its source', async () => {
  const session = (id: string, date: string): HistorySession => ({ id, date, title: 'Practice', outcome: 'done', setsDone: 1, setsPlanned: 1, goodCount: 0, cards: [] });
  const points = [{ sessionId: 'first', date: '2026-01-01', value: 8 }, { sessionId: 'middle', date: '2026-01-08', value: 12 }, { sessionId: 'last', date: '2026-01-15', value: 11 }];
  const fetchImpl = (async (input: RequestInfo | URL) => new Response(JSON.stringify(String(input).endsWith('/middle')
    ? { session: session('middle', '2026-01-08') }
    : { state: 'available', comparisons: [{ cardId: 'bridge', itemVersion: 'v1', source: 'keeper', unit: 'reps', set: 1, side: 1, state: 'comparable', baseline: { value: 8, session: session('first', '2026-01-01') }, latest: { value: 11, session: session('last', '2026-01-15') }, trend: { points, omitted: 0 } }] }))) as typeof fetch;
  render(<ExerciseComparison exercise={{ id: 'bridge', itemVersion: 'v1', name: 'Glute bridge' } as CollectionExercise} fetchImpl={fetchImpl} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Practice trend, set 1, +3 reps' }));
  expect(screen.getByRole('dialog', { name: 'Glute bridge practice trend' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Starting reference · 8 reps · 2026-01-01' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '11 reps · 2026-01-15' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '12 reps · 2026-01-08' }));
  expect(await screen.findByText(/Jan 8: Practice, Done/)).toBeTruthy();
  expect(screen.getByRole('dialog', { name: 'Source practice' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Back to trend' }));
  expect(screen.getByRole('button', { name: '12 reps · 2026-01-08' })).toBeTruthy();
});

it('separates other versions and explains uncertain order without showing a latest result', async () => {
  const first: HistorySession = { id: 'first', date: '2026-01-01', title: 'Practice', outcome: 'done', setsDone: 1, setsPlanned: 1, goodCount: 0, cards: [] };
  const comparison = { cardId: 'bridge', itemVersion: 'v1', source: 'keeper', unit: 'reps', set: 1, side: 1, state: 'order-unknown', baseline: { value: 8, session: first }, latest: null };
  const fetchImpl = (async () => new Response(JSON.stringify({ state: 'available', comparisons: [
    { ...comparison, set: 2 }, comparison, { ...comparison, itemVersion: 'v2' },
  ] }))) as typeof fetch;
  render(<ExerciseComparison exercise={{ id: 'bridge', itemVersion: 'v1' } as CollectionExercise} fetchImpl={fetchImpl} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Practice trend' }));
  expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent))
    .toEqual(['Set 1 · keeper entered', 'Set 2 · keeper entered']);
  expect(screen.getAllByText(/Session order is uncertain/)).toHaveLength(2);
  fireEvent.change(screen.getByLabelText('Exercise version'), { target: { value: 'v2' } });
  expect(screen.getByRole('button', { name: 'Starting reference · 8 reps · 2026-01-01' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /\+\d+ reps/ })).toBeNull();
});

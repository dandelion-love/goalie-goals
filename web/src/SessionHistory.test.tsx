import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { App } from './App';
import { ParentHome } from './ParentHome';
import { SessionHistory } from './SessionHistory';
import { MemoryPauseStore } from './pain';
import type { HistorySession } from './history';
import type { AuditEntry } from './approvals';
import type { WakeLockController } from './wakeLock';
import { keeperServer, todayWith } from './session.fixture';

// Story 113 AC2, AC4, AC5: recent sessions on both homes, newest first, apart from the approvals.
// Invented demo content only.

const wake: WakeLockController = {
  status: 'active',
  acquire: async () => 'active',
  release: async () => {},
  subscribe: () => () => {},
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Newest first, as the server sends them: one of each ending. */
const SESSIONS: HistorySession[] = [
  {
    id: 'rec-3',
    date: '2026-01-07',
    title: 'Strong middle',
    outcome: 'done',
    setsDone: 4,
    setsPlanned: 4,
    goodCount: 3,
    cards: [
      { cardId: 'plank', name: 'Front plank', setsDone: 2, setsPlanned: 2, work: '20 s hold', goodCount: 2, goodCues: ['Stay board-straight', 'Keep breathing'] },
      { cardId: 'glute-bridge', name: 'Glute bridge', setsDone: 2, setsPlanned: 2, work: '12 reps', goodCount: 1, goodCues: ['Ribs down'] },
    ],
  },
  {
    id: 'rec-2',
    date: '2026-01-06',
    title: 'Strong middle',
    outcome: 'stopped',
    setsDone: 1,
    setsPlanned: 4,
    goodCount: 0,
    cards: [
      { cardId: 'plank', name: 'Front plank', setsDone: 1, setsPlanned: 2, work: '20 s hold', goodCount: 0, goodCues: [] },
      { cardId: 'glute-bridge', name: 'Glute bridge', setsDone: 0, setsPlanned: 2, work: '12 reps', goodCount: 0, goodCues: [] },
    ],
  },
  {
    id: 'rec-1',
    date: '2026-01-05',
    title: 'Strong middle',
    outcome: 'hurt',
    setsDone: 1,
    setsPlanned: 4,
    goodCount: 1,
    cards: [
      { cardId: 'plank', name: 'Front plank', setsDone: 1, setsPlanned: 2, work: '20 s hold', goodCount: 1, goodCues: [] },
      { cardId: 'glute-bridge', name: 'Glute bridge', setsDone: 0, setsPlanned: 2, work: '12 reps', goodCount: 0, goodCues: [] },
    ],
  },
];

describe('starting references', () => {
  it.each([false, true])('shows versioned counts and opens the original source for parent=%s', async (parent) => {
    const source: HistorySession = { ...SESSIONS[0], id: 'original', cards: [{ ...SESSIONS[0].cards[1], itemVersion: 'bridge-v1', counted: true, actualCounts: [
      { set: 1, side: 1, value: 8, unit: 'reps', enteredBy: 'keeper' },
      { set: 2, side: 1, value: 12, unit: 'reps', enteredBy: 'keeper' },
    ] }] };
    const fetchImpl = (async (input: RequestInfo | URL) => String(input) === '/api/history/baselines'
      ? json({ baselines: [{ cardId: 'glute-bridge', itemVersion: 'bridge-v1', source: 'keeper', unit: 'reps', set: 1, side: 1, recordId: 'original', sourceSession: source }, { cardId: 'glute-bridge', itemVersion: 'bridge-v1', source: 'keeper', unit: 'reps', set: 2, side: 1, recordId: 'original', sourceSession: source }] })
      : json({ sessions: [] })) as typeof fetch;
    render(<SessionHistory parent={parent} fetchImpl={fetchImpl} />);
    fireEvent.click(await screen.findByText('Glute bridge'));
    expect(screen.getByText(/Set 1: 8 reps \(keeper entered\) — Jan 7/)).toBeTruthy();
    expect(screen.getByText(/Set 2: 12 reps \(keeper entered\) — Jan 7/)).toBeTruthy();
    fireEvent.click(screen.getAllByText(/Jan 7: Strong middle, Done/)[0]);
    expect(screen.getAllByText('Glute bridge: 2 of 2 sets, target 12 reps').length).toBeGreaterThan(0);
    expect(screen.queryByText('Source session unavailable; evidence cannot be verified.')).toBeNull();
  });
});

describe('weekly summary', () => {
  it('separates activity, keeper-entered work and timer evidence', async () => {
    const fetchImpl = (async (input: RequestInfo | URL) => String(input).startsWith('/api/history/weekly?')
      ? json({ activity: { sessions: 2, finished: 1, stopped: 1 }, work: { reps: 20, contacts: 0, efforts: 0 }, evidence: { completedTimers: 2, earlyTimers: 1, unavailableCards: 1, partialCards: 2 } })
      : json({ sessions: [], baselines: [] })) as typeof fetch;
    render(<SessionHistory fetchImpl={fetchImpl} />);
    fireEvent.click(screen.getByText("This week's recorded practice"));
    expect(await screen.findByText('Activity: 2 recorded sessions; 1 finished and 1 stopped.')).toBeTruthy();
    expect(screen.getByText('Keeper-entered work: 20 reps, 0 contacts, 0 efforts.')).toBeTruthy();
    expect(screen.getByText(/Evidence: 2 completed timers, 1 ended early, 1 exercise records without usable evidence, 2 with partial coverage/)).toBeTruthy();
  });
});

describe('partial starting references', () => {
  it('labels an incomplete source without inferring the missing set', async () => {
    const source: HistorySession = { ...SESSIONS[1], id: 'partial-session', cards: [{ ...SESSIONS[0].cards[1], itemVersion: 'bridge-v1', setsDone: 1, counted: true, actualCounts: [
      { set: 1, side: 1, value: 8, unit: 'reps', enteredBy: 'keeper' },
    ] }] };
    const fetchImpl = (async (input: RequestInfo | URL) => String(input) === '/api/history/baselines'
      ? json({ baselines: [{ cardId: 'glute-bridge', itemVersion: 'bridge-v1', source: 'keeper', unit: 'reps', set: 1, side: 1, recordId: source.id, sourceSession: source }] })
      : json({ sessions: [] })) as typeof fetch;
    render(<SessionHistory fetchImpl={fetchImpl} />);
    fireEvent.click(await screen.findByText('Glute bridge'));
    expect(screen.getByText('Some source sessions are partial or missing observations; unrecorded work remains unknown.')).toBeTruthy();
  });
});

describe('squat evidence', () => {
  it('labels set-specific feedback and leaves older cues unattributed', async () => {
    const session = { ...SESSIONS[0], cards: [SESSIONS[0].cards[0], {
      ...SESSIONS[0].cards[1], itemVersion: 'bridge-reviewed',
      setFeedback: [{ set: 2, cueId: 1, cueText: 'Ribs down', source: 'session-feedback' as const }],
    }] };
    render(<SessionHistory fetchImpl={(async () => json({ sessions: [session] })) as typeof fetch} />);
    fireEvent.click((await screen.findByText(/Jan 7: Strong middle/)).closest('summary')!);
    expect(screen.getByText('Set 2 session feedback: Ribs down.')).toBeTruthy();
    expect(screen.getByText('No feedback recorded for set 1.')).toBeTruthy();
    expect(screen.getByText('Set unknown.')).toBeTruthy();
    expect(screen.queryByText('Looked good: Ribs down.')).toBeNull();
  });
  it('distinguishes timer completion, early end, and unrecorded physical side', async () => {
    const sample: HistorySession = { ...SESSIONS[0], cards: [
      { ...SESSIONS[0].cards[0], work: '20 s hold each side', timed: true, timerSets: [
        { set: 1, side: 1, elapsedSeconds: 20, status: 'completed', source: 'timer' },
        { set: 1, side: 2, elapsedSeconds: 4, status: 'ended-early', source: 'timer' },
      ] },
      { ...SESSIONS[0].cards[0], cardId: 'older-hold', timed: true, timerSets: null },
    ] };
    render(<SessionHistory fetchImpl={(async () => json({ sessions: [sample] })) as typeof fetch} />);
    fireEvent.click((await screen.findByText(/Jan 7: Strong middle/)).closest('summary')!);
    expect(screen.getByText(/side 1 \(left or right not recorded\): timer completed at 20 seconds/)).toBeTruthy();
    expect(screen.getByText(/side 2 \(left or right not recorded\): timer ended early at 4 seconds/)).toBeTruthy();
    expect(screen.getByText('Timer evidence unavailable.')).toBeTruthy();
  });
  it('shows keeper counts separately from the target and marks older counts unavailable', async () => {
    const sample: HistorySession = { ...SESSIONS[0], cards: [
      { ...SESSIONS[0].cards[1], counted: true, actualCounts: [
        { set: 1, side: 1, value: 8, unit: 'reps', enteredBy: 'keeper' },
        { set: 2, side: 1, value: 12, unit: 'reps', enteredBy: 'keeper' },
      ] },
      { ...SESSIONS[1].cards[1], cardId: 'older-bridge', counted: true, actualCounts: null },
    ] };
    render(<SessionHistory fetchImpl={(async () => json({ sessions: [sample] })) as typeof fetch} />);
    fireEvent.click((await screen.findByText(/Jan 7: Strong middle/)).closest('summary')!);
    expect(screen.getByText('Glute bridge: 2 of 2 sets, target 12 reps')).toBeTruthy();
    expect(screen.getByText('Set 1: 8 reps (keeper entered).')).toBeTruthy();
    expect(screen.getByText('Set 2: 12 reps (keeper entered).')).toBeTruthy();
    expect(screen.getByText('Actual count unavailable.')).toBeTruthy();
  });
  it.each([true, false])('shows qualifying evidence without claiming an unlock to parent=%s', async (parent) => {
    const fetchImpl = (async (input: RequestInfo | URL) => String(input) === '/api/history/squat-evidence'
      ? json({ status: 'ready-for-parent' }) : json({ sessions: [] })) as typeof fetch;
    render(<SessionHistory parent={parent} fetchImpl={fetchImpl} />);
    expect(await screen.findByText(/Two qualifying squat sessions are recorded. Ready for parent consideration/)).toBeTruthy();
    expect(screen.getByText(/Paused box squat needs its own approval/)).toBeTruthy();
    expect(screen.queryByText(/unlocked/i)).toBeNull();
  });
  it.each([true, false])('shows missing parent confirmation to parent=%s', async (parent) => {
    const fetchImpl = (async (input: RequestInfo | URL) => String(input) === '/api/history/squat-evidence'
      ? json({ status: 'unknown', detail: 'missing-confirmation' }) : json({ sessions: [] })) as typeof fetch;
    render(<SessionHistory parent={parent} fetchImpl={fetchImpl} />);
    expect(await screen.findByText(/recorded squat needs parent confirmation for each set/)).toBeTruthy();
    expect(screen.getByText(/evidence incomplete or unknown/)).toBeTruthy();
  });
  it('lets only the parent enter a completed set and shows the shared unknown state', async () => {
    const sample: HistorySession = { id: 'rec-squat-001', date: '2026-01-05', title: 'Example', outcome: 'done',
      setsDone: 1, setsPlanned: 2, goodCount: 0, cards: [{ cardId: 'squat-to-box', itemVersion: 'card-version',
        name: 'Squat to box', setsDone: 1, setsPlanned: 2, work: '10 reps', goodCount: 0, goodCues: [], squatSets: [] }] };
    const writes: unknown[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/history/squat-set') { writes.push(JSON.parse(String(init?.body))); return json({ ok: true }); }
      if (String(input) === '/api/history/squat-evidence') return json({ status: 'unknown', detail: 'below-target' });
      return json({ sessions: [sample] });
    }) as typeof fetch;
    const { unmount } = render(<SessionHistory parent fetchImpl={fetchImpl} />);
    expect(await screen.findByText(/Squat readiness: evidence incomplete or unknown/)).toBeTruthy();
    expect(screen.getByText(/recorded squat is below the ladder goal/)).toBeTruthy();
    fireEvent.click(await screen.findByText(/Example, Done/));
    fireEvent.change(screen.getByLabelText('Reps completed'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Every rep clean?'), { target: { value: 'yes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save set' }));
    await waitFor(() => expect(writes).toEqual([{ id: sample.id, version: 'card-version', set: 0, actualReps: 10, clean: true, previous: null }]));
    unmount();
    render(<SessionHistory fetchImpl={fetchImpl} />);
    fireEvent.click(await screen.findByText(/Example, Done/));
    expect(screen.queryByLabelText('Reps completed')).toBeNull();
    expect(screen.getByText(/Squat readiness: evidence incomplete or unknown/)).toBeTruthy();
    expect(screen.getByText(/recorded squat is below the ladder goal/)).toBeTruthy();
  });
});

const APPROVAL: AuditEntry = {
  id: 'e1',
  at: '2026-01-05T09:00:00Z',
  action: 'approved',
  actorRole: 'parent',
  kind: 'plan',
  title: 'Session: Strong middle',
  reason: null,
};

/** Wraps a fake API: the history and the audit log answer with the lists above. */
function withHistory(base: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/history/sessions') return json({ sessions: SESSIONS });
    if (url === '/api/audit') return json({ events: [APPROVAL] });
    return base(input, init);
  }) as unknown as typeof fetch;
}

function parentApi(): typeof fetch {
  return withHistory((async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/api/progress/summary')) {
      const streak = { current: 1, best: 1 };
      return json({ date: '2026-01-07', xp: { total: 10, today: 0 }, team: streak, keeper: streak, parent: streak, today: null, runs: [] });
    }
    if (url === '/api/approvals/pending') return json({ requests: [] });
    if (url === '/api/schedule') return json({ days: [1, 3, 5] });
    return json({ error: 'not found' }, 404);
  }) as unknown as typeof fetch);
}

/** The list's lines, in the order shown. */
async function lines() {
  const panel = await screen.findByRole('article', { name: 'Recent sessions' });
  await within(panel).findByText(/Jan 7: Strong middle, Done/);
  return { panel, items: within(panel).getAllByRole('listitem').filter((li) => li.parentElement?.classList.contains('session-list')) };
}

afterEach(cleanup);

describe('recent sessions on both homes (AC2, AC5)', () => {
  it('keeper home: newest first, with the day, session, ending, sets and cues', async () => {
    render(<App fetchImpl={withHistory(keeperServer(todayWith()).fetchImpl)} wakeLock={wake} pauseStore={new MemoryPauseStore()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open navigation menu' }));
    fireEvent.click(await screen.findByRole('button', { name: 'History' }));
    expect(screen.getByRole('heading', { name: 'History', level: 1 })).toBeTruthy();
    const { items } = await lines();
    expect(items.map((li) => li.querySelector('summary')!.textContent)).toEqual([
      'Jan 7: Strong middle, Done4 of 4 sets, 3 good-form cues',
      'Jan 6: Strong middle, Stopped1 of 4 sets, 0 good-form cues',
      'Jan 5: Strong middle, Stopped for safety1 of 4 sets, 1 good-form cue',
    ]);
    fireEvent.click(items[0].querySelector('summary')!);
    fireEvent.click(within(items[0]).getByRole('button', { name: 'Back to sessions' }));
    expect(items[0].querySelector('details')!.open).toBe(false);
    expect(document.activeElement).toBe(items[0].querySelector('summary'));
  });

  it('parent home: the same list, and opening one shows each card and the cues rated good', async () => {
    render(<ParentHome layout="compact" fetchImpl={parentApi()} />);
    const { items } = await lines();
    expect(items).toHaveLength(3);
    const newest = items[0];
    fireEvent.click(newest.querySelector('summary')!);
    expect(newest.querySelector('details')!.open).toBe(true);
    expect(within(newest).getByText('Front plank: 2 of 2 sets, target 20 s hold')).toBeTruthy();
    expect(within(newest).getByText('Looked good: Stay board-straight, Keep breathing.')).toBeTruthy();
    expect(within(newest).getByText('Glute bridge: 2 of 2 sets, target 12 reps')).toBeTruthy();
    expect(within(newest).getByText('Looked good: Ribs down.')).toBeTruthy();
    // A card version the server no longer knows: the count, without cue text.
    expect(within(items[2]).getByText('1 good-form cue.')).toBeTruthy();
    // Parent wording never gives the keeper a pronoun.
    expect(document.body.textContent).not.toMatch(/\b(he|she|his|her|him|hers)\b/i);
  });

  it('a home with no sessions yet says so', async () => {
    render(<SessionHistory fetchImpl={(async () => json({ sessions: [] })) as unknown as typeof fetch} />);
    expect(await screen.findByText('No sessions yet.')).toBeTruthy();
  });

  it('a failed load offers Retry in its own space', async () => {
    let fail = true;
    const fetchImpl = (async () => (fail ? json({ error: 'x' }, 500) : json({ sessions: SESSIONS }))) as unknown as typeof fetch;
    render(<SessionHistory fetchImpl={fetchImpl} />);
    expect(await screen.findByText("Couldn't load recent sessions.")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Jan 7: Strong middle, Done/)).toBeTruthy();
  });
});

describe('approvals keep their own list (AC4)', () => {
  it.each(['keeper', 'parent'] as const)('%s home: sessions and approvals in separate panels', async (who) => {
    if (who === 'keeper') {
      render(<App fetchImpl={withHistory(keeperServer(todayWith()).fetchImpl)} wakeLock={wake} pauseStore={new MemoryPauseStore()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Open navigation menu' }));
      fireEvent.click(await screen.findByRole('button', { name: 'History' }));
    } else {
      render(<ParentHome layout="compact" fetchImpl={parentApi()} />);
    }
    const { panel } = await lines();
    if (who === 'keeper') { fireEvent.click(await screen.findByRole('button', { name: 'Open navigation menu' })); fireEvent.click(screen.getByRole('button', { name: 'Training' })); }
    const approvals = await screen.findByRole('article', { name: 'History' });
    await within(approvals).findByText(/Session: Strong middle/);
    expect(within(panel).queryByText(/approved/)).toBeNull();
    expect(within(approvals).queryByText(/good-form/)).toBeNull();
    // Recent sessions come before the approvals on the page.
    expect(panel.compareDocumentPosition(approvals) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

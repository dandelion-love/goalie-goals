import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { App } from './App';
import { RESUME_TEXT, SessionPlayer, WAKE_FALLBACK_TEXT } from './SessionPlayer';
import { cueForSet, STOP_UNDO_MS } from './player';
import { KEEP_AWAKE_TAP_MS } from './Countdown';
import { fetchToday, type SessionResult } from './training';
import type { WakeLockController, WakeStatus } from './wakeLock';
import { BRIDGE, PLANK, demoSession, keeperServer, todayWith } from './session.fixture';

/** A wake lock that answers `result`, counting acquires and releases. */
function fakeWake(result: WakeStatus) {
  let status: WakeStatus = 'off';
  const listeners = new Set<(s: WakeStatus) => void>();
  const set = (s: WakeStatus) => {
    status = s;
    listeners.forEach((l) => l(s));
  };
  const lock = {
    acquired: 0,
    released: 0,
    get status() {
      return status;
    },
    async acquire() {
      lock.acquired += 1;
      set(result);
      return status;
    },
    async release() {
      lock.released += 1;
      set('off');
    },
    subscribe(l: (s: WakeStatus) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return lock satisfies WakeLockController;
}

/** The quality rubric's iPad sizes in CSS px (its audit rig): portrait and landscape. */
const SIZES = [
  { name: 'iPad portrait', width: 820, height: 1180, layout: 'medium', panes: 'player-stack' },
  { name: 'iPad landscape', width: 1180, height: 820, layout: 'expanded', panes: 'player-panes' },
] as const;

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  window.dispatchEvent(new Event('resize'));
}

const click = (name: string | RegExp) => {
  if (name === 'Set done') {
    fireEvent.click(screen.getByRole('button', { name: 'Finish set' }));
    const input = screen.getByLabelText(/Actual .* completed/) as HTMLInputElement;
    if (!input.value) fireEvent.change(input, { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm set' }));
    return;
  }
  fireEvent.click(screen.getByRole('button', { name }));
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setViewport(1024, 768);
});

it('shows the paused squat pose and keeps the pause cue visible through both sets', () => {
  const ordinary = { ...BRIDGE, id: 'squat-to-box', cues: ['Hips back first', 'Knees follow toes'] };
  const paused = { ...ordinary, id: 'squat-to-box-pause', name: 'Paused box squat', cues: [...ordinary.cues, 'Pause above box'] };
  const { container } = render(<SessionPlayer session={demoSession({ warmUp: [], coolDown: [], cards: [paused] })} layout="medium" wakeLock={fakeWake('active')} onExit={() => {}} />);

  click('How to');
  const instructions = screen.getByRole('region', { name: 'Paused box squat instructions' });
  expect(within(instructions).getByRole('img', { name: 'Keeper holding the squat just above a box' })).toBeTruthy();
  expect(within(instructions).getByText('Pause above box')).toBeTruthy();
  click('Done, return to set');
  click('Start set 1');
  expect(container.querySelector('.set-cue')?.textContent).toContain('Pause above box');
  click('Set done');
  click('Skip');
  click('Skip rest');
  expect(container.querySelector('.set-cue')?.textContent).toContain('Pause above box');
  expect(cueForSet(ordinary, 1)).toBe('Hips back first');
  expect(cueForSet(ordinary, 2)).toBe('Knees follow toes');
});

it('holds the timed set while instructions are open and resumes the same timer', () => {
  vi.useFakeTimers();
  render(<SessionPlayer session={demoSession({ warmUp: [], coolDown: [], cards: [PLANK] })} layout="medium" wakeLock={fakeWake('active')} onExit={() => {}} />);
  click('Start set 1');
  act(() => vi.advanceTimersByTime(17_000));
  expect(screen.getByRole('button', { name: '3 left' })).toBeTruthy();
  click('How to');
  act(() => vi.advanceTimersByTime(30_000));
  expect(screen.getByRole('button', { name: '3 left' }).matches(':disabled')).toBe(true);
  expect(screen.getByRole('region', { name: `${PLANK.name} instructions` })).toBeTruthy();
  click('Done, return to set');
  expect(screen.getByRole('button', { name: '3 left' }).matches(':disabled')).toBe(false);
  act(() => vi.advanceTimersByTime(30_000));
  expect(screen.getByRole('button', { name: '3 left' })).toBeTruthy();
  click('Resume timer');
  act(() => vi.advanceTimersByTime(1_000));
  expect(screen.getByRole('button', { name: '2 left' })).toBeTruthy();
});

it('records completed and early timers without counting instruction time', () => {
  vi.useFakeTimers();
  const finish = vi.fn();
  render(<SessionPlayer session={demoSession({ warmUp: [], coolDown: [], cards: [PLANK] })} layout="medium" wakeLock={fakeWake('active')} onFinish={finish} onExit={() => {}} />);
  click('Start set 1');
  act(() => vi.advanceTimersByTime(20_000));
  click('Skip');
  click('Skip rest');
  act(() => vi.advanceTimersByTime(5_000));
  click('How to');
  act(() => vi.advanceTimersByTime(30_000));
  click('Done, return to set');
  click('Resume timer');
  act(() => vi.advanceTimersByTime(2_000));
  click('End set');
  click('Skip');
  expect(finish).toHaveBeenCalledOnce();
  expect(finish.mock.calls[0][0].cards[0].timerSets).toEqual([
    { set: 1, side: 1, elapsedSeconds: 20, status: 'completed' },
    { set: 2, side: 1, elapsedSeconds: 7, status: 'ended-early' },
  ]);
});

it('keeps the counted reps and set unchanged after reading the steps', () => {
  render(<SessionPlayer session={demoSession({ warmUp: [], coolDown: [], cards: [BRIDGE] })} layout="medium" wakeLock={fakeWake('active')} onExit={() => {}} />);
  click('Start set 1');
  click('+1');
  click('+1');
  expect(screen.getByText('10')).toBeTruthy();
  click('How to');
  expect(screen.getByRole('button', { name: '+1' }).matches(':disabled')).toBe(true);
  click('Done, return to set');
  expect(screen.getByText('10')).toBeTruthy();
  click('+1');
  expect(screen.getByText('9')).toBeTruthy();
});

it.each([['wall-push-up', 'Wall push-up'], ['squat-to-box', 'Squat to box']])('switches the approved %s figure to still poses and keeps the steps if the image fails', (id, name) => {
  const listeners = new Set<() => void>();
  const media = { matches: false, addEventListener: (_: string, cb: () => void) => { listeners.add(cb); }, removeEventListener: (_: string, cb: () => void) => { listeners.delete(cb); } };
  vi.stubGlobal('matchMedia', () => media);
  const wall = { ...PLANK, id, name, figureUrl: `/api/training/cards/${id}/figure.svg?v=approved`, figureStill: 'data:image/svg+xml;base64,PHN2Zy8+' };
  render(<SessionPlayer session={demoSession({ warmUp: [], cards: [wall] })} layout="medium" wakeLock={fakeWake('active')} onExit={() => {}} />);
  const figure = screen.getByRole('img', { name: `${name}: how the move looks` });
  expect(figure.getAttribute('src')).toBe(`${wall.figureUrl}#motion`);
  act(() => { media.matches = true; listeners.forEach((listener) => listener()); });
  expect(figure.getAttribute('src')).toBe(wall.figureUrl);
  fireEvent.error(figure);
  const still = screen.getByRole('img', { name: `${name}: still positions` });
  expect(still.getAttribute('src')).toBe(wall.figureStill);
  fireEvent.error(still);
  expect(screen.getByText('Picture unavailable. Follow the steps below.')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Steps' })).toBeTruthy();
});

describe('session player', () => {
  const { width, height, layout, panes } = SIZES[1];
  it('shows the path, then plays warm-up, each card with feedback, cool-down and the finish screen', async () => {
    setViewport(width, height);
    const wake = fakeWake('active');
    const results: SessionResult[] = [];
    const server = keeperServer(todayWith());
    render(<App fetchImpl={server.fetchImpl} wakeLock={wake} onSessionFinish={(r) => results.push(r)} />);

    // The lesson path: today's approved session at the top, as a path of steps.
    const path = await screen.findByRole('list', { name: 'Steps in Strong middle' });
    expect(within(path).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Warm-up, 2 min',
      'Front plank · 2 sets of 20 s hold, rest 45 s',
      'Glute bridge · 2 sets of 12 reps, rest 45 s',
      'Cool-down, 1 min',
      'Finish',
    ]);
    expect(screen.getByText('About 7 minutes')).toBeTruthy();
    expect(server.urls.some((u) => /^\/api\/training\/today\?date=\d{4}-\d{2}-\d{2}$/.test(u))).toBe(true);
    click('Start session');

    const player = screen.getByRole('region', { name: 'Session player' });
    expect(player.getAttribute('data-layout')).toBe(layout);
    expect(player.querySelector(`.${panes}`)).not.toBeNull();
    await vi.waitFor(() => expect(wake.acquired).toBe(1));
    expect(screen.queryByText(WAKE_FALLBACK_TEXT)).toBeNull();

    // Warm-up.
    expect(screen.getByRole('heading', { name: 'March on the spot' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '1:00 left', description: 'March on the spot' })).toBeTruthy();
    click('Next');
    click('Next');

    // Front plank: figure with its credit line, steps, cues and common mistakes.
    expect(screen.getByRole('heading', { name: 'Front plank', level: 1 })).toBeTruthy();
    const img = screen.getByRole('img', { name: 'Front plank: how the move looks' });
    expect(img.getAttribute('src')).toBe(PLANK.figureUrl);
    expect(screen.getByText(PLANK.credit)).toBeTruthy();
    expect(screen.getByText(PLANK.steps[0])).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Cues' })).toBeTruthy();
    expect(screen.getByText(/Hips sagging toward the floor/)).toBeTruthy();
    click('Start set 1');
    expect(screen.getByRole('button', { name: '20 left', description: 'Hold, set 1 of 2' })).toBeTruthy();
    click('End set');

    // Immediate feedback names the cue, never the person.
    expect(screen.getByRole('heading', { name: 'How did set 1 look?' })).toBeTruthy();
    click('Stay board-straight');
    expect(screen.getByRole('status').textContent).toBe('Stay board-straight: nice');
    expect(screen.getByRole('button', { name: '45 left', description: 'Rest' })).toBeTruthy();
    click('Skip rest');
    click('End set');
    click('Skip');

    // Glute bridge: a rep counter up to the set's target.
    expect(screen.getByRole('heading', { name: 'Glute bridge', level: 1 })).toBeTruthy();
    click('Start set 1');
    expect(screen.getByText('reps target').closest('.counter')!.textContent).toBe('Set 1 of 2, 12 reps target');
    click('+1');
    expect(screen.getByText('reps left').closest('.counter')!.querySelector('.counter-value')!.textContent).toBe('11');
    for (let i = 0; i < 13; i += 1) click('+1');
    // The counter shows reps left, down to 0.
    const counter = screen.getByText('reps left').closest('.counter')!;
    expect(counter.querySelector('.counter-value')!.textContent).toBe('0');
    expect((screen.getByRole('button', { name: '+1' }) as HTMLButtonElement).disabled).toBe(true);
    click('Set done');
    click('Push through heels');
    click('Skip rest');
    click('Set done');
    click('Skip');

    // Cool-down, then the finish screen.
    expect(screen.getByRole('heading', { name: 'Easy walk and slow breaths' })).toBeTruthy();
    click('Next');
    expect(screen.getByRole('heading', { name: 'Session done' })).toBeTruthy();
    expect(screen.getByText('Stay board-straight')).toBeTruthy();
    expect(screen.queryByText(/one more/i)).toBeNull();
    await vi.waitFor(() => expect(wake.released).toBe(1));
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      itemId: 'session-starter',
      itemVersion: 'sha256:session2',
      outcome: 'done',
      praised: ['Stay board-straight', 'Push through heels'],
      setsDone: 4,
    });

    click('Done for today');
    expect(await screen.findByText("Today's session is done. See you next time.")).toBeTruthy();
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Today', level: 1 })));
    expect(screen.queryByRole('button', { name: 'Start session' })).toBeNull();
  });
});

it('requires an actual nonzero rep confirmation before recording a set', () => {
  render(<SessionPlayer session={demoSession({ warmUp: [], coolDown: [], cards: [BRIDGE] })} layout="medium" wakeLock={fakeWake('active')} onExit={() => {}} />);
  click('Start set 1');
  click('Finish set');
  const confirm = screen.getByRole('button', { name: 'Confirm set' }) as HTMLButtonElement;
  const input = screen.getByLabelText(/Actual reps completed/);
  expect(confirm.disabled).toBe(true);
  fireEvent.change(input, { target: { value: '0' } });
  expect(confirm.disabled).toBe(true);
  fireEvent.change(input, { target: { value: '3' } });
  expect(confirm.disabled).toBe(false);
  fireEvent.click(confirm);
  expect(screen.getByRole('heading', { name: 'How did set 1 look?' })).toBeTruthy();
});

// Story 112: the card's setup, why and parent checks, and one cue a set, for a hold card and a
// reps card, in portrait and landscape.
describe.each([
  { kind: 'hold', card: PLANK, endSet: 'End set' },
  { kind: 'reps', card: BRIDGE, endSet: 'Set done' },
])('the card in the player for a $kind card (story 112)', ({ card, endSet }) => {
  const one = demoSession({ warmUp: [], coolDown: [], cards: [card] });

  it.each(SIZES)('shows the setup, why and parent checks before set 1, under Start, on $name (AC1)', ({ width, height, layout }) => {
    setViewport(width, height);
    render(<SessionPlayer session={one} layout={layout} wakeLock={fakeWake('active')} onExit={() => {}} />);
    const controls = document.querySelector<HTMLElement>('.player-controls')!;
    const start = within(controls).getByRole('button', { name: 'Start set 1' });
    // Start keeps its place: the first thing in the controls, ahead of the intro.
    expect(controls.contains(start)).toBe(true);
    fireEvent.click(within(controls).getByText('For the parent', { selector: 'summary' }));
    const intro = within(controls).getByRole('region', { name: 'For the parent' });
    expect(start.compareDocumentPosition(intro) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const line of [card.setup.space, card.setup.equipment, card.setup.parent, card.why]) {
      expect(within(intro).getByText(line)).toBeTruthy();
    }
    expect(within(intro).getByText('Space')).toBeTruthy();
    expect(within(intro).getByText('Position')).toBeTruthy();
    expect(within(intro).getByText('Why')).toBeTruthy();
    const checks = within(intro).getByRole('heading', { name: 'Watch for' }).nextElementSibling as HTMLElement;
    expect(within(checks).getAllByRole('listitem').map((li) => li.textContent)).toEqual(card.parentCheck);
    // Nothing in the intro is a control: Start stays the one action.
    expect(within(intro).queryAllByRole('button')).toEqual([]);
  });

  it('shows one cue large by the timer or counter, a different one each set, with the steps still there (AC2)', () => {
    render(<SessionPlayer session={one} layout="expanded" wakeLock={fakeWake('active')} onExit={() => {}} />);
    const controls = () => document.querySelector<HTMLElement>('.player-controls')!;
    const cueNow = () => controls().querySelector('.set-cue')?.textContent;
    expect(cueNow()).toBe(`Cue: ${card.cues[0]}`);
    click('Start set 1');
    expect(cueNow()).toBe(`Cue: ${card.cues[0]}`);
    // The cue leads the controls, right above the timer or counter.
    expect(controls().firstElementChild?.classList.contains('set-cue')).toBe(true);
    expect(screen.queryByRole('region', { name: 'For the parent' })).toBeNull();
    const side = document.querySelector<HTMLElement>('.player-side')!;
    for (const step of card.steps) expect(within(side).getByText(step)).toBeTruthy();
    click(endSet);
    expect(cueNow()).toBeUndefined();
    click('Skip');
    click('Skip rest');
    expect(cueNow()).toBe(`Cue: ${card.cues[1]}`);
  });

  it('lists the parent checks beside the cue buttons when rating, and rates by cue (AC3)', () => {
    const results: SessionResult[] = [];
    render(<SessionPlayer session={one} layout="medium" wakeLock={fakeWake('active')} onFinish={(r) => results.push(r)} onExit={() => {}} />);
    click('Start set 1');
    click(endSet);
    const ask = document.querySelector<HTMLElement>('.feedback-ask')!;
    fireEvent.click(within(ask).getByText('What to watch', { selector: 'summary' }));
    const checks = within(ask).getByRole('heading', { name: 'Watch for' }).nextElementSibling as HTMLElement;
    expect(within(checks).getAllByRole('listitem').map((li) => li.textContent)).toEqual(card.parentCheck);
    // The checks are read, not tapped: the buttons are still the card's cues and Skip.
    expect(within(ask).getAllByRole('button').map((b) => b.textContent)).toEqual([...card.cues, 'Skip']);
    click(card.cues[0]);
    expect(screen.getByRole('status').textContent).toBe(`${card.cues[0]}: nice`);
    click('Skip rest');
    click(endSet);
    click('Skip');
    // A rating is still the cue itself, as the server and a later story read it.
    expect(results[0].praised).toEqual([card.cues[0]]);
  });
});

describe('stopping', () => {
  it('"Something hurts" ends the session at once with a calm screen and a hook result', async () => {
    const results: SessionResult[] = [];
    const wake = fakeWake('active');
    render(
      <SessionPlayer session={demoSession()} layout="medium" wakeLock={wake} onFinish={(r) => results.push(r)} onExit={() => {}} />,
    );
    click('Something hurts');
    expect(screen.getByRole('heading', { name: 'Good call stopping' })).toBeTruthy();
    expect(screen.getByText(/Tell an adult now/)).toBeTruthy();
    expect(results.map((r) => r.outcome)).toEqual(['hurt']);
    await vi.waitFor(() => expect(wake.released).toBe(1));
  });

  it('Stop ends with a positive screen', () => {
    render(<SessionPlayer session={demoSession()} layout="expanded" wakeLock={fakeWake('active')} onExit={() => {}} />);
    click('Stop');
    expect(screen.getByRole('heading', { name: 'Good call' })).toBeTruthy();
  });

  /** Front plank, set 1, five seconds into the 20 s hold. */
  async function midHold(onFinish?: (r: SessionResult) => void, onExit = () => {}) {
    vi.useFakeTimers();
    const wake = fakeWake('active');
    render(
      <SessionPlayer
        session={demoSession({ warmUp: [], coolDown: [] })}
        layout="expanded"
        wakeLock={wake}
        onFinish={onFinish}
        onExit={onExit}
      />,
    );
    await act(async () => {});
    click('Start set 1');
    act(() => vi.advanceTimersByTime(5_000));
    expect(screen.getByRole('button', { name: '15 left', description: 'Hold, set 1 of 2' })).toBeTruthy();
    return wake;
  }

  it('Stop ends the set at once, before Resume is offered (AC4)', async () => {
    const results: SessionResult[] = [];
    await midHold((r) => results.push(r));
    click('Stop');
    // The set is over: the player and its timer are gone from the screen at once.
    expect(screen.queryByRole('region', { name: 'Session player' })).toBeNull();
    expect(screen.queryByRole('button', { name: /left$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'End set' })).toBeNull();
    // Then the calm stop screen offers Resume, with focus on it.
    expect(screen.getByRole('heading', { name: 'Good call' })).toBeTruthy();
    const resume = screen.getByRole('button', { name: 'Resume' });
    expect(document.activeElement).toBe(resume);
    expect(screen.getByText(RESUME_TEXT)).toBeTruthy();
    // The held timer does not run on behind the stop screen.
    act(() => vi.advanceTimersByTime(STOP_UNDO_MS - 1_000));
    const held = document.querySelector('.timer-time')!;
    expect(held.textContent).toBe('15');
    expect(results).toEqual([]);
  });

  it('Resume brings back the same set and the same time left (AC4)', async () => {
    const results: SessionResult[] = [];
    await midHold((r) => results.push(r));
    click('Stop');
    act(() => vi.advanceTimersByTime(STOP_UNDO_MS - 1_000));
    click('Resume');
    expect(screen.getByRole('region', { name: 'Session player' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Front plank', level: 1 })).toBeTruthy();
    expect(screen.getByRole('button', { name: '15 left', description: 'Hold, set 1 of 2' })).toBeTruthy();
    // The window is gone with the stop screen: the session goes on, and the timer runs again.
    act(() => vi.advanceTimersByTime(STOP_UNDO_MS));
    expect(screen.getByRole('button', { name: '10 left', description: 'Hold, set 1 of 2' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Good call' })).toBeNull();
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByRole('heading', { name: 'How did set 1 look?' })).toBeTruthy();
    expect(results).toEqual([]);
  });

  it(`after ${STOP_UNDO_MS / 1000} s without Resume, the session is over (AC4)`, async () => {
    const results: SessionResult[] = [];
    const wake = await midHold((r) => results.push(r));
    click('Stop');
    act(() => vi.advanceTimersByTime(STOP_UNDO_MS));
    expect(screen.getByRole('heading', { name: 'Good call' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Done for today' })).toBeTruthy();
    expect(results.map((r) => r.outcome)).toEqual(['stopped']);
    await act(async () => {});
    expect(wake.released).toBe(1);
  });

  it('Done for today during the Resume window ends the session once (AC4)', async () => {
    const results: SessionResult[] = [];
    const onExit = vi.fn();
    await midHold((r) => results.push(r), onExit);
    click('Stop');
    click('Done for today');
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.outcome)).toEqual(['stopped']);
    act(() => vi.advanceTimersByTime(STOP_UNDO_MS));
    expect(results).toHaveLength(1);
  });

  it('Something hurts still pauses at once, mid-set, with no Resume (AC4)', async () => {
    const results: SessionResult[] = [];
    await midHold((r) => results.push(r));
    click('Something hurts');
    expect(screen.getByRole('heading', { name: 'Good call stopping' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(results.map((r) => r.outcome)).toEqual(['hurt']);
  });
});

describe('wake lock in the player (AC2)', () => {
  it('without a wake lock, shows the notice and pauses a timer until tapped once a minute', async () => {
    vi.useFakeTimers();
    render(<SessionPlayer session={demoSession()} layout="medium" wakeLock={fakeWake('fallback')} onExit={() => {}} />);
    await act(async () => {});
    expect(screen.getByText(WAKE_FALLBACK_TEXT)).toBeTruthy();

    act(() => vi.advanceTimersByTime(KEEP_AWAKE_TAP_MS - 1_000));
    expect(screen.getByRole('button', { name: '11 left', description: 'March on the spot' })).toBeTruthy();
    act(() => vi.advanceTimersByTime(2_000));
    const waiting = screen.getByRole('button', { name: /^1[01] left$/, description: 'March on the spot' });
    expect(screen.getByText('Tap the timer to keep going.')).toBeTruthy();
    act(() => vi.advanceTimersByTime(30_000));
    expect(screen.getByRole('heading', { name: 'March on the spot' })).toBeTruthy();

    fireEvent.click(waiting);
    act(() => vi.advanceTimersByTime(12_000));
    expect(screen.getByRole('heading', { name: 'Arm circles' })).toBeTruthy();
  });

  it('with a wake lock, runs the timers without asking for taps', async () => {
    vi.useFakeTimers();
    render(<SessionPlayer session={demoSession()} layout="medium" wakeLock={fakeWake('active')} onExit={() => {}} />);
    await act(async () => {});
    expect(screen.queryByText(WAKE_FALLBACK_TEXT)).toBeNull();
    act(() => vi.advanceTimersByTime(61_000));
    expect(screen.getByRole('heading', { name: 'Arm circles' })).toBeTruthy();
    expect(screen.queryByText('Tap to keep going')).toBeNull();
  });

  it('times a hold and a rest, then moves on by itself', async () => {
    vi.useFakeTimers();
    render(
      <SessionPlayer
        session={demoSession({ warmUp: [], coolDown: [] })}
        layout="expanded"
        wakeLock={fakeWake('active')}
        onExit={() => {}}
      />,
    );
    click('Start set 1');
    act(() => vi.advanceTimersByTime(21_000));
    expect(screen.getByRole('heading', { name: 'How did set 1 look?' })).toBeTruthy();
    click('Keep breathing');
    act(() => vi.advanceTimersByTime(46_000));
    expect(screen.getByRole('button', { name: /left$/, description: 'Hold, set 2 of 2' })).toBeTruthy();
  });
});

describe('AC3: no approved session for today', () => {
  const lastApproved = demoSession({ itemVersion: 'sha256:session1', cards: [PLANK], minutes: 4 });

  it('offers the last approved version or rest, never the waiting one', async () => {
    const server = keeperServer(todayWith({ today: null, lastApproved, waiting: 2 }));
    render(<App fetchImpl={server.fetchImpl} wakeLock={fakeWake('active')} />);
    expect(await screen.findByText(/Today's session is waiting for your parent\. You can do the last approved version, or rest\./)).toBeTruthy();
    expect(screen.getByText('Last approved version')).toBeTruthy();
    expect(screen.queryByText('Glute bridge')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start session' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Rest today' })).toBeTruthy();

    click('Do last version');
    expect(screen.getByText('Step 1 of 3')).toBeTruthy();
    click('Next');
    click('Next');
    expect(screen.getByRole('heading', { name: 'Front plank', level: 1 })).toBeTruthy();
  });

  it('offers rest only when nothing approved exists', async () => {
    const server = keeperServer(todayWith({ today: null, lastApproved: null, waiting: 1 }));
    render(<App fetchImpl={server.fetchImpl} wakeLock={fakeWake('active')} />);
    expect(await screen.findByText(/Rest today: recovery counts too\./)).toBeTruthy();
    expect(screen.queryByRole('list', { name: /^Steps in/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Start session|Do last version/ })).toBeNull();
    click('Rest today');
    expect(screen.getByText('Rest day chosen. Recovery is part of training.')).toBeTruthy();
  });

  it('shows a planned rest day', async () => {
    const server = keeperServer(todayWith({ planned: false, today: null }));
    render(<App fetchImpl={server.fetchImpl} wakeLock={fakeWake('active')} />);
    expect(await screen.findByText('Rest day. Recovery is part of training.')).toBeTruthy();
  });

  it('shows no session when today cannot be loaded', async () => {
    render(<App fetchImpl={keeperServer(() => ({}) as never).fetchImpl} wakeLock={fakeWake('active')} />);
    expect(await screen.findByText(/Couldn't load today's session/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Start session/ })).toBeNull();
  });

  it('ignores a fallback sent alongside an approved session', async () => {
    const { fetchImpl } = keeperServer(todayWith({ lastApproved }));
    const today = await fetchToday(fetchImpl);
    expect(today.today?.itemVersion).toBe('sha256:session2');
    expect(today.lastApproved).toBeNull();
  });
});

it('offers a participation result and progression link only after a completed session', () => {
  const exit = vi.fn();
  const card = { ...BRIDGE, dose: { ...BRIDGE.dose, sets: 1 } };
  render(<SessionPlayer session={demoSession({ warmUp: [], coolDown: [], cards: [card] })} layout="medium" wakeLock={fakeWake('active')} onExit={exit} />);
  click('Start set 1');
  click('Finish set');
  fireEvent.change(screen.getByLabelText(/Actual reps completed/), { target: { value: '8' } });
  click('Confirm set');
  click('Skip');
  expect(screen.getByText('You showed up and completed your practice.')).toBeTruthy();
  click('Explore progression');
  expect(exit).toHaveBeenCalledWith('tree');
});

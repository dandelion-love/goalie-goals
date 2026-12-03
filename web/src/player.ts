// The session player as a pure state machine, so the flow is testable without timers.
//
// Steps: warm-up moves, then each approved card, then a cool-down. A card runs
// ready -> work (set 1, side 1) -> [work side 2] -> feedback -> rest -> work (set 2) ... ->
// feedback after the last set -> next step. Timers only time work and rest; nothing races the
// clock. The keeper may stop at any time, and "Something hurts" ends the session at once.
// Stop also ends the set at once: the player holds where it is (`stopping`) while the stop
// screen offers Resume for STOP_UNDO_MS, and only then is the session over ('stop-final').

import type { Card, CardLog, Move, Session } from './training';

export type Step =
  | { kind: 'moves'; label: 'Warm-up' | 'Cool-down'; moves: Move[] }
  | { kind: 'card'; card: Card };

export type Phase =
  | { kind: 'move'; index: number }
  | { kind: 'ready' }
  | { kind: 'work'; set: number; side: number; reps: number }
  | { kind: 'feedback'; set: number }
  | { kind: 'rest'; set: number };

export type Outcome = 'done' | 'stopped' | 'hurt';

/** How long the stop screen offers Resume before the session is over. */
export const STOP_UNDO_MS = 5_000;

export interface PlayerState {
  step: number;
  phase: Phase;
  outcome: Outcome | null;
  /** Feedback shown now; it names the cue, never the person. */
  feedback: string | null;
  praised: string[];
  setsDone: number;
  /** Each card's sets done and cue ids rated good, in the session's order (story 113). */
  cards: CardLog[];
  /** The warm-up was logged (or the session has none): the session credit is earned from here. */
  warmUpLogged: boolean;
  /**
   * Stop was tapped: the set has ended and nothing moves on, but the step, phase and timers are
   * kept as they were, so Resume carries on with the same set. Cleared by 'resume'; the session
   * is over at 'stop-final'.
   */
  stopping: boolean;
}

export type Action =
  | { type: 'next' }
  | { type: 'rep' }
  | { type: 'set-reps'; reps: number }
  | { type: 'timed-end'; elapsedSeconds: number; status: 'completed' | 'ended-early' }
  | { type: 'praise'; cue: string }
  | { type: 'stop'; outcome: 'stopped' | 'hurt' }
  | { type: 'resume' }
  | { type: 'stop-final' };

export function stepsOf(session: Session): Step[] {
  const steps: Step[] = [];
  if (session.warmUp.length) steps.push({ kind: 'moves', label: 'Warm-up', moves: session.warmUp });
  for (const card of session.cards) steps.push({ kind: 'card', card });
  if (session.coolDown.length) steps.push({ kind: 'moves', label: 'Cool-down', moves: session.coolDown });
  return steps;
}

function firstPhase(step: Step): Phase {
  return step.kind === 'moves' ? { kind: 'move', index: 0 } : { kind: 'ready' };
}

export function initialState(steps: Step[]): PlayerState {
  return {
    step: 0,
    phase: steps.length ? firstPhase(steps[0]) : { kind: 'ready' },
    outcome: steps.length ? null : 'done',
    feedback: null,
    praised: [],
    setsDone: 0,
    cards: steps.flatMap((st) =>
      st.kind === 'card' ? [{ cardId: st.card.id, itemVersion: st.card.itemVersion, setsDone: 0, cues: [] }] : [],
    ),
    warmUpLogged: !steps.some((st) => st.kind === 'moves' && st.label === 'Warm-up'),
    stopping: false,
  };
}

/** The feedback line for a cue: the cue and a word of praise, never a name. */
export function praiseFor(cue: string): string {
  return `${cue}: nice`;
}

/**
 * The one cue shown large during a set (story 112): the card's cues in turn, one a set, so the
 * keeper hears a different one each set and the steps can stay below the timer.
 */
export function cueForSet(card: Card, set: number): string | null {
  if (!card.cues.length) return null;
  if (card.id === 'squat-to-box-pause') {
    const pauseCue = card.cues.find((cue) => cue === 'Pause above box');
    if (pauseCue) return pauseCue;
  }
  return card.cues[(Math.max(1, set) - 1) % card.cues.length];
}

/** How many reps make a set's target for counted work; holds are timed instead. */
export function repTarget(card: Card): number {
  return card.dose.kind === 'hold' ? 0 : card.dose.reps ?? 0;
}

/** The card log of the step the player is on, changed by `f` (story 113). */
function logCard(steps: Step[], s: PlayerState, f: (log: CardLog) => CardLog): CardLog[] {
  const index = steps.slice(0, s.step).filter((st) => st.kind === 'card').length;
  return s.cards.map((log, i) => (i === index ? f(log) : log));
}

function nextStep(steps: Step[], s: PlayerState): PlayerState {
  const leaving = steps[s.step];
  const warmUpLogged = s.warmUpLogged || (leaving.kind === 'moves' && leaving.label === 'Warm-up');
  const step = s.step + 1;
  if (step >= steps.length) return { ...s, warmUpLogged, outcome: 'done', feedback: null };
  return { ...s, warmUpLogged, step, phase: firstPhase(steps[step]), feedback: null };
}

export function reduce(steps: Step[], s: PlayerState, action: Action): PlayerState {
  if (s.outcome) return s;
  // Something hurts ends the session at once, even from the stop screen.
  if (action.type === 'stop' && action.outcome === 'hurt') return { ...s, outcome: 'hurt', stopping: false, feedback: null };
  if (action.type === 'stop') return { ...s, stopping: true };
  if (action.type === 'resume') return s.stopping ? { ...s, stopping: false } : s;
  if (action.type === 'stop-final') return s.stopping ? { ...s, outcome: 'stopped', stopping: false, feedback: null } : s;
  // While stopped, the set is over: nothing counts or moves on until Resume.
  if (s.stopping) return s;
  const step = steps[s.step];
  const p = s.phase;

  if (step.kind === 'moves') {
    if (action.type !== 'next' || p.kind !== 'move') return s;
    return p.index + 1 < step.moves.length ? { ...s, phase: { kind: 'move', index: p.index + 1 } } : nextStep(steps, s);
  }

  const { dose } = step.card;
  switch (p.kind) {
    case 'ready':
      return action.type === 'next' ? { ...s, phase: { kind: 'work', set: 1, side: 1, reps: 0 }, feedback: null } : s;
    case 'work':
      if (action.type === 'set-reps') {
        const target = repTarget(step.card);
        return target && Number.isInteger(action.reps) && action.reps >= 0 && action.reps <= target ? { ...s, phase: { ...p, reps: action.reps } } : s;
      }
      if (action.type === 'rep') {
        const target = repTarget(step.card);
        return target && p.reps < target ? { ...s, phase: { ...p, reps: p.reps + 1 } } : s;
      }
      if (action.type !== 'next' && action.type !== 'timed-end') return s;
      if (action.type === 'timed-end' && (dose.kind !== 'hold' || !dose.seconds ||
        !Number.isInteger(action.elapsedSeconds) || action.elapsedSeconds < 0 ||
        (action.status === 'completed' ? action.elapsedSeconds !== dose.seconds : action.elapsedSeconds >= dose.seconds))) return s;
      const cards = action.type === 'timed-end'
        ? logCard(steps, s, (log) => ({ ...log, timerSets: [...(log.timerSets ?? []), { set: p.set, side: p.side, elapsedSeconds: action.elapsedSeconds, status: action.status }] }))
        : dose.kind !== 'hold' && p.reps > 0
        ? logCard(steps, s, (log) => ({ ...log, actualCounts: [...(log.actualCounts ?? []), { set: p.set, side: p.side, value: p.reps, unit: dose.kind as 'reps' | 'contacts' | 'efforts' }] }))
        : s.cards;
      if (dose.per_side && p.side === 1) return { ...s, cards, phase: { kind: 'work', set: p.set, side: 2, reps: 0 } };
      return {
        ...s,
        phase: { kind: 'feedback', set: p.set },
        setsDone: s.setsDone + 1,
        cards: logCard(steps, { ...s, cards }, (log) => ({ ...log, setsDone: log.setsDone + 1 })),
        feedback: null,
      };
    case 'feedback': {
      if (action.type === 'rep') return s;
      // Keep the approved cue position with its set. A skipped set has no positive mark.
      const cueId = action.type === 'praise' ? step.card.cues.indexOf(action.cue) : -1;
      const cards = logCard(steps, s, (log) => cueId < 0
        ? { ...log, setFeedback: log.setFeedback ?? [] }
        : { ...log, cues: [...log.cues, cueId], setFeedback: [...(log.setFeedback ?? []), { set: p.set, cueId }] });
      const praised =
        action.type === 'praise'
          ? {
              praised: [...s.praised, action.cue],
              feedback: praiseFor(action.cue),
            }
          : { feedback: null };
      if (p.set < dose.sets) return { ...s, ...praised, cards, phase: { kind: 'rest', set: p.set } };
      const moved = nextStep(steps, { ...s, cards });
      return { ...moved, ...praised, outcome: moved.outcome, feedback: praised.feedback };
    }
    case 'rest':
      return action.type === 'next' ? { ...s, phase: { kind: 'work', set: p.set + 1, side: 1, reps: 0 }, feedback: null } : s;
    default:
      return s;
  }
}

/** Short words for where the keeper is, for the path and the header. */
export function stepTitle(step: Step): string {
  return step.kind === 'moves' ? step.label : step.card.name;
}

/**
 * Seconds a step takes by the session estimate (story 120): its moves at their own seconds, or
 * the card's share as the server sent it. Null when a card came without it (an older saved copy).
 */
export function stepSeconds(step: Step): number | null {
  if (step.kind === 'moves') return step.moves.reduce((s, m) => s + m.seconds, 0);
  return typeof step.card.seconds === 'number' ? step.card.seconds : null;
}

/** Seconds left from step `from` on, the step itself included; null when any is unknown. */
export function secondsLeft(steps: Step[], from: number): number | null {
  let total = 0;
  for (const step of steps.slice(from)) {
    const s = stepSeconds(step);
    if (s === null) return null;
    total += s;
  }
  return total;
}

/**
 * Minutes left in plain words, in whole minutes rounded as the session's own minutes are, so at
 * the first step it matches "About N minutes" on Today. Never "0 min": under 30 s reads
 * "Under a minute left".
 */
export function minutesLeftText(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  return minutes < 1 ? 'Under a minute left' : `About ${minutes} min left`;
}

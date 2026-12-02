import { useEffect, useState } from 'react';
import { LoadSpace, useSettled } from './Loading';
import { shortDate } from './dates';
import { ENDING_TEXT, fetchHistory, setsLine, type HistoryCard, type HistorySession } from './history';
import { EmptyState } from './Interface';
import { fetchToday, localDate, type Today } from './training';

// Recent sessions on both homes (story 113), in a panel of their own so approvals never bury
// them (the approvals History stays its own list). Newest first; opening a session shows each
// card's sets and the cues rated good. Plain words about the session, never about a person.

function formatDay(date: string): string {
  const d = new Date(`${date}T00:00:00`);
  return Number.isNaN(d.getTime()) ? date : shortDate(d);
}

function cardLine(c: HistoryCard): string {
  return `${c.name}: ${c.setsDone} of ${c.setsPlanned} ${c.setsPlanned === 1 ? 'set' : 'sets'}, target ${c.work}`;
}

function goodLine(c: HistoryCard): string | null {
  if (c.goodCues.length) return `Looked good: ${c.goodCues.join(', ')}.`;
  if (c.goodCount) return `${c.goodCount} good-form ${c.goodCount === 1 ? 'cue' : 'cues'}.`;
  return null;
}

function SquatSetForm({ session, card, set, fetchImpl, onSaved }: { session: HistorySession; card: HistoryCard; set: number; fetchImpl?: typeof fetch; onSaved: () => void }) {
  const saved = card.squatSets?.[set];
  const [reps, setReps] = useState(saved ? String(saved.actualReps) : '');
  const [clean, setClean] = useState(saved ? (saved.clean ? 'yes' : 'no') : '');
  const [message, setMessage] = useState('');
  async function save() {
    setMessage('Saving…');
    try {
      const response = await (fetchImpl ?? fetch)('/api/history/squat-set', {
        method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ id: session.id, version: card.itemVersion, set, actualReps: Number(reps), clean: clean === 'yes', previous: saved ?? null }),
      });
      if (!response.ok) throw new Error('save failed');
      setMessage('Saved.');
      onSaved();
    } catch { setMessage('Could not save. Check the reps and try again.'); }
  }
  return <div className="squat-set">
    <p>Set {set + 1}</p>
    <label>Reps completed <input type="number" min="1" step="1" value={reps} onChange={(e) => setReps(e.target.value)} /></label>{' '}
    <label>Every rep clean? <select value={clean} onChange={(e) => setClean(e.target.value)}><option value="">Choose</option><option value="yes">Yes</option><option value="no">No</option></select></label>{' '}
    <button type="button" disabled={!reps || !clean} onClick={save}>Save set</button>
    <span role="status">{message}</span>
  </div>;
}

export function SquatEvidenceStatus({ fetchImpl, refresh = 0 }: { fetchImpl?: typeof fetch; refresh?: number }) {
  const [evidence, setEvidence] = useState<{ status: 'unknown' | 'held' | 'one-qualifying' | 'ready-for-parent'; detail?: string }>({ status: 'unknown' });
  useEffect(() => {
    let live = true;
    (fetchImpl ?? fetch)('/api/history/squat-evidence', { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Requested-With': 'XMLHttpRequest' } })
      .then((r) => r.ok ? r.json() : Promise.reject()).then((v: { status?: string; detail?: string }) => { if (live) setEvidence({ status: v.status === 'held' || v.status === 'one-qualifying' || v.status === 'ready-for-parent' ? v.status : 'unknown', detail: v.detail }); })
      .catch(() => { if (live) setEvidence({ status: 'unknown' }); });
    return () => { live = false; };
  }, [fetchImpl, refresh]);
  const details: Record<string, string> = {
    'no-record': ' No squat session is recorded yet.',
    ambiguous: ' The order of recorded sessions is unclear.',
    incomplete: ' A recorded squat has incomplete evidence.',
    'missing-confirmation': ' A recorded squat needs parent confirmation for each set.',
    'not-clean': ' A recorded squat was not all clean.',
    'below-target': ' A recorded squat is below the ladder goal.',
    'safety-unknown': ' Safety and session order still need checking.',
  };
  const label = evidence.status === 'held' ? 'Squat progress is on hold.' : evidence.status === 'one-qualifying' ? 'One qualifying squat session is recorded.' : evidence.status === 'ready-for-parent' ? 'Two qualifying squat sessions are recorded. Ready for parent consideration.' : `Squat readiness: evidence incomplete or unknown.${details[evidence.detail ?? ''] ?? ''}`;
  return <p className="meta">{label} Paused box squat needs its own approval.</p>;
}

export function SessionLine({ session, parent, fetchImpl, onSaved, initiallyOpen }: { session: HistorySession; parent: boolean; fetchImpl?: typeof fetch; onSaved: () => void; initiallyOpen?: boolean }) {
  return (
    <li>
      <details className="session-record" open={initiallyOpen}>
        <summary>
          <span className="session-head">{`${formatDay(session.date)}: ${session.title}, ${ENDING_TEXT[session.outcome]}`}</span>
          <span className="meta">{setsLine(session)}</span>
        </summary>
        <ul className="session-cards">
          {session.cards.map((c) => {
            const good = c.setFeedback === undefined ? goodLine(c) : null;
            const unobserved = c.setFeedback === undefined ? [] : Array.from({ length: c.setsDone }, (_, index) => index + 1)
              .filter((set) => !c.setFeedback?.some((mark) => mark.set === set));
            return (
              <li key={c.cardId}>
                <span>{cardLine(c)}</span>
                {c.counted && !c.actualCounts?.length && <span className="meta">Actual count unavailable.</span>}
                {c.actualCounts?.map((count) => <span className="meta" key={`${count.set}:${count.side}`}>Set {count.set}{c.work.includes('each side') ? `, side ${count.side}` : ''}: {count.value} {count.unit} (keeper entered).</span>)}
                {c.timed && !c.timerSets?.length && <span className="meta">Timer evidence unavailable.</span>}
                {c.timerSets?.map((timer) => <span className="meta" key={`timer:${timer.set}:${timer.side}`}>Set {timer.set}{c.work.includes('each side') ? `, side ${timer.side} (left or right not recorded)` : ''}: {timer.status === 'completed' ? 'timer completed' : 'timer ended early'} at {timer.elapsedSeconds} seconds. Timer evidence; form was not observed.</span>)}
                {c.setFeedback?.map((mark) => <span className="meta" key={`feedback:${mark.set}`}>
                  Set {mark.set} session feedback: {mark.cueText ?? 'Cue unavailable'}.
                </span>)}
                {unobserved.length > 0 && <span className="meta">No feedback recorded for {unobserved.length === 1 ? 'set' : 'sets'} {unobserved.join(', ')}.</span>}
                {good && <><span className="meta">{good}</span><span className="meta">Set unknown.</span></>}
                {c.cardId === 'squat-to-box' && c.squatSets?.map((s, index) => s &&
                  <span className="meta" key={index}>Set {index + 1}: {s.actualReps} reps, {s.clean ? 'all clean' : 'not all clean'} (parent confirmed).</span>)}
                {parent && c.cardId === 'squat-to-box' && c.itemVersion && Array.from({ length: c.setsDone }, (_, set) =>
                  <SquatSetForm key={`${c.itemVersion}:${set}`} session={session} card={c} set={set} fetchImpl={fetchImpl} onSaved={onSaved} />)}
              </li>
            );
          })}
        </ul>
        <button type="button" className="secondary" onClick={(event) => {
          const details = event.currentTarget.closest('details');
          if (details) { details.open = false; details.querySelector('summary')?.focus(); }
        }}>Back to sessions</button>
      </details>
    </li>
  );
}

type Weekly = { start: string; endExclusive: string; activity: { sessions: number; finished: number; stopped: number }; work: { reps: number; contacts: number; efforts: number }; evidence: { completedTimers: number; earlyTimers: number; unavailableCards: number; partialCards: number } };
function WeeklySummary({ fetchImpl, refresh }: { fetchImpl?: typeof fetch; refresh: number }) {
  const [value, setValue] = useState<Weekly | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    const today = new Date();
    const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
    (fetchImpl ?? fetch)(`/api/history/weekly?start=${localDate(monday)}`, { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Requested-With': 'XMLHttpRequest' } })
      .then((r) => r.ok ? r.json() : Promise.reject())
      .then((result: Weekly) => { if (!result.activity || !result.work || !result.evidence) throw new Error('invalid summary'); if (live) { setValue(result); setError(false); } })
      .catch(() => { if (live) { setValue(null); setError(true); } });
    return () => { live = false; };
  }, [fetchImpl, refresh]);
  return <details><summary>This week's recorded practice</summary>
    {error ? <p>Weekly summary unavailable. Connect and try again.</p> : !value ? <p>Loading weekly summary…</p> : <>
      <p>Activity: {value.activity.sessions} recorded sessions; {value.activity.finished} finished and {value.activity.stopped} stopped.</p>
      <p>Keeper-entered work: {value.work.reps} reps, {value.work.contacts} contacts, {value.work.efforts} efforts.</p>
      <p>Evidence: {value.evidence.completedTimers} completed timers, {value.evidence.earlyTimers} ended early, {value.evidence.unavailableCards} exercise records without usable evidence, {value.evidence.partialCards} with partial coverage.</p>
      <p>Recorded values are not a form assessment. Offline sessions may be missing until sync; older records may lack actual work.</p>
    </>}
  </details>;
}

type Baseline = { cardId: string; itemVersion: string; source: 'keeper' | 'timer'; unit: string; set: number; side: number; recordId: string; sourceSession: HistorySession | null };

/** The pinned source is independent of the recent-session limit. */
function StartingReferences({ fetchImpl, refresh, parent }: { fetchImpl?: typeof fetch; refresh: number; parent: boolean }) {
  const [state, setState] = useState<{ kind: 'loading' | 'error' } | { kind: 'ready'; baselines: Baseline[] }>({ kind: 'loading' });
  const [today, setToday] = useState<Today | null>(null);
  useEffect(() => {
    let live = true;
    fetchToday(fetchImpl).then((value) => { if (live) setToday(value); }).catch(() => { if (live) setToday(null); });
    (fetchImpl ?? fetch)('/api/history/baselines', { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Requested-With': 'XMLHttpRequest' } })
      .then((r) => r.ok ? r.json() : Promise.reject())
      .then((v: { baselines: Baseline[] }) => { if (live && Array.isArray(v.baselines)) setState({ kind: 'ready', baselines: v.baselines }); })
      .catch(() => { if (live) setState({ kind: 'error' }); });
    return () => { live = false; };
  }, [fetchImpl, refresh]);
  return <section className="starting-references" aria-labelledby="starting-references-title">
    <h3 id="starting-references-title">Starting references</h3>
    <p className="meta">The first recorded observation for each exercise version and source stays here. Offline records can arrive later, so we cannot always tell which session happened first. A timer records time, not form.</p>
    {state.kind === 'loading' && <p>Loading starting references…</p>}
    {state.kind === 'error' && <p>Starting references are unavailable. Connect and try again.</p>}
    {state.kind === 'ready' && state.baselines.length === 0 && <><p>No observations recorded yet. Record an actual count or complete a timer during approved practice to create a reference. Older records without observations remain unknown.</p>{today?.paused ? <p>Training is paused; a parent must clear the pause.</p> : today?.returnPending ? <p>A parent-reviewed return is needed before training.</p> : today && today.waiting > 0 ? <p>There are approval requests waiting. Ask a parent to review the plan and exercises.</p> : today?.today ? <p>An approved session is ready today.</p> : today && !today.planned ? <p>There is no planned session today.</p> : <p>A parent approves the plan and exercises before practice.</p>}</>}
    {state.kind === 'ready' && Array.from(state.baselines.reduce((groups, pin) => {
      const key = JSON.stringify([pin.cardId, pin.itemVersion]);
      groups.set(key, [...(groups.get(key) ?? []), pin]);
      return groups;
    }, new Map<string, Baseline[]>())).map(([key, pins]) => {
      const first = pins[0];
      const name = pins.flatMap((pin) => pin.sourceSession?.cards ?? []).find((card) => card.cardId === first.cardId && card.itemVersion === first.itemVersion)?.name ?? first.cardId;
      const sessions = [...new Map(pins.flatMap((pin) => pin.sourceSession ? [[pin.sourceSession.id, pin.sourceSession] as const] : [])).values()];
      return <details className="starting-reference" key={key}>
        <summary>{name}</summary>
        <ul>{pins.map((pin) => {
          const card = pin.sourceSession?.cards.find((c) => c.cardId === pin.cardId && c.itemVersion === pin.itemVersion);
          const count = pin.source === 'keeper' ? card?.actualCounts?.find((v) => v.set === pin.set && v.side === pin.side && v.unit === pin.unit) : undefined;
          const timer = pin.source === 'timer' ? card?.timerSets?.find((v) => v.set === pin.set && v.side === pin.side && v.status === 'completed') : undefined;
          const side = card?.work.includes('each side') ? `, side ${pin.side}` : '';
          const value = count ? `${count.value} ${count.unit} (keeper entered)` : timer ? `${timer.elapsedSeconds} seconds (timer completed; form not observed)` : 'observation unavailable';
          return <li key={`${pin.source}:${pin.unit}:${pin.set}:${pin.side}`}>Set {pin.set}{side}: {value}{pin.sourceSession ? ` — ${formatDay(pin.sourceSession.date)}` : ' — source unavailable'}</li>;
        })}</ul>
        {pins.some((pin) => {
          const session = pin.sourceSession;
          const card = session?.cards.find((c) => c.cardId === pin.cardId && c.itemVersion === pin.itemVersion);
          if (!session || !card) return true;
          const expected = card.setsPlanned * (card.work.includes('each side') ? 2 : 1);
          const observed = pin.source === 'keeper' ? card.actualCounts?.length ?? 0 : card.timerSets?.filter((timer) => timer.status === 'completed').length ?? 0;
          return session.outcome !== 'done' || card.setsDone < card.setsPlanned || observed < expected;
        }) && <p>Some source sessions are partial or missing observations; unrecorded work remains unknown.</p>}
        {pins.some((pin) => pin.sourceSession?.cards.some((card) => card.cardId === pin.cardId && card.itemVersion === pin.itemVersion && card.work.includes('each side'))) && <p>Side numbers do not identify left or right; unrecorded sides remain unknown.</p>}
        <ol className="session-list">{sessions.map((session) => <SessionLine key={session.id} session={session} parent={parent} fetchImpl={fetchImpl} onSaved={() => {}} />)}</ol>
      </details>;
    })}
  </section>;
}

export function SessionHistory({
  fetchImpl,
  refresh = 0,
  onSettled,
  parent = false,
}: {
  fetchImpl?: typeof fetch;
  /** Reload when this changes (a session recorded, the app reconnected). */
  refresh?: number;
  onSettled?: () => void;
  parent?: boolean;
}) {
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'ready'; data: HistorySession[] } | { kind: 'error' }>({
    kind: 'loading',
  });
  const [attempt, setAttempt] = useState(0);
  useSettled(state.kind !== 'loading', onSettled);

  useEffect(() => {
    let live = true;
    fetchHistory(fetchImpl)
      .then((data) => live && setState({ kind: 'ready', data }))
      .catch(() => live && setState({ kind: 'error' }));
    return () => {
      live = false;
    };
  }, [fetchImpl, refresh, attempt]);

  return (
    <article className="card sessions" aria-labelledby="sessions-title" aria-busy={state.kind === 'loading'}>
      <StartingReferences fetchImpl={fetchImpl} refresh={refresh + attempt} parent={parent} />
      <WeeklySummary fetchImpl={fetchImpl} refresh={refresh + attempt} />
      <h2 id="sessions-title">Recent sessions</h2>
      <SquatEvidenceStatus fetchImpl={fetchImpl} refresh={refresh + attempt} />
      {state.kind !== 'ready' && (
        <LoadSpace
          failed={state.kind === 'error'}
          lines={2}
          message="Couldn't load recent sessions."
          onRetry={() => {
            setState({ kind: 'loading' });
            setAttempt((n) => n + 1);
          }}
        />
      )}
      {state.kind === 'ready' && state.data.length === 0 && <EmptyState>No sessions yet.</EmptyState>}
      {state.kind === 'ready' && state.data.length > 0 && (
        <ol className="session-list">
          {state.data.map((s) => (
            <SessionLine key={s.id} session={s} parent={parent} fetchImpl={fetchImpl} onSaved={() => setAttempt((n) => n + 1)} />
          ))}
        </ol>
      )}
    </article>
  );
}

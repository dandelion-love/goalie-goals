import { useEffect, useId, useRef, useState } from 'react';
import Dialog from '@mui/material/Dialog';
import type { CollectionExercise } from './CardCollection';
import type { HistorySession } from './history';
import { SessionLine } from './SessionHistory';

type Point = { value: number; session: HistorySession };
type TrendPoint = { value: number; date: string; sessionId: string };
type Comparison = {
  cardId: string; itemVersion: string; source: 'keeper' | 'timer'; unit: string; set: number; side: number;
  state: 'comparable' | 'one-point' | 'order-unknown' | 'baseline-incomplete' | 'incomplete-work';
  baseline: Point | null; latest: Point | null; trend?: { points: TrendPoint[]; omitted: number };
};
const options = { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Requested-With': 'XMLHttpRequest' } } as const;

function changeLabel(row: Comparison) {
  if (row.state !== 'comparable' || !row.baseline || !row.latest) return null;
  const change = row.latest.value - row.baseline.value;
  if (!change) return 'No change';
  const value = Math.abs(change);
  const unit = value === 1 ? row.unit.replace(/s$/, '') : row.unit;
  return `${change > 0 ? '+' : '−'}${value} ${unit}`;
}
function slotLabel(row: Comparison) {
  const bilateral = row.baseline?.session.cards.some((card) => card.cardId === row.cardId && card.work.includes('each side'));
  return `Set ${row.set}${bilateral ? `, side ${row.side}` : ''}`;
}

export function ExerciseComparison({ exercise, fetchImpl = fetch }: { exercise: CollectionExercise; fetchImpl?: typeof fetch }) {
  const titleId = useId();
  const [version, setVersion] = useState(exercise.itemVersion);
  const [data, setData] = useState<{ state: 'loading' | 'error' | 'ready'; comparisons: Comparison[] }>({ state: 'loading', comparisons: [] });
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<HistorySession | null>(null);
  const [sourceStatus, setSourceStatus] = useState('');
  const sourceRequest = useRef(0);
  const sourceTitle = useRef<HTMLHeadingElement>(null);
  const trendTitle = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let live = true;
    setData({ state: 'loading', comparisons: [] });
    fetchImpl(`/api/history/comparisons?card=${encodeURIComponent(exercise.id)}`, options)
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((result: { state: string; comparisons: Comparison[] }) => {
        if (live) setData(result.state === 'available' && Array.isArray(result.comparisons)
          ? { state: 'ready', comparisons: result.comparisons } : { state: 'error', comparisons: [] });
      })
      .catch(() => { if (live) setData({ state: 'error', comparisons: [] }); });
    return () => { live = false; sourceRequest.current++; };
  }, [exercise.id, exercise.itemVersion, fetchImpl]);
  useEffect(() => { if (source) sourceTitle.current?.focus(); }, [source]);
  const all = data.comparisons.filter((row) => row.cardId === exercise.id)
    .sort((first, second) => first.set - second.set || first.side - second.side);
  const versions = [...new Set(all.map((row) => row.itemVersion))].filter((value) => value !== exercise.itemVersion);
  const current = all.filter((row) => row.itemVersion === exercise.itemVersion);
  const headline = current.find((row) => row.state === 'comparable');
  const change = headline ? changeLabel(headline) : null;
  const slot = headline ? slotLabel(headline) : null;
  const points = headline?.trend?.points ?? [];
  const maximum = Math.max(1, ...points.map((point) => point.value));
  if (data.state === 'loading') return null;

  function clearSource() {
    sourceRequest.current++;
    setSource(null);
    setSourceStatus('');
  }
  function close() {
    clearSource();
    setOpen(false);
  }
  async function showSource(sessionId: string) {
    const request = ++sourceRequest.current;
    setSource(null);
    setSourceStatus('Loading source session…');
    try {
      const response = await fetchImpl(`/api/history/sessions/${encodeURIComponent(sessionId)}`, options);
      if (!response.ok) throw new Error('unavailable');
      const body: { session?: HistorySession } = await response.json();
      if (body.session?.id !== sessionId) throw new Error('invalid session');
      if (request !== sourceRequest.current) return;
      setSource(body.session);
      setSourceStatus('');
    } catch {
      if (request === sourceRequest.current) setSourceStatus('Source session unavailable.');
    }
  }

  const rows = all.filter((row) => row.itemVersion === version);
  return <>
    <button type="button" className="secondary practice-trend-action"
      aria-label={change && slot ? `Practice trend, ${slot.toLowerCase()}, ${change}` : 'Practice trend'}
      onClick={() => setOpen(true)}>
      <span>{slot ?? 'Practice trend'}</span>
      {change && <strong>{change}</strong>}
      {points.length > 1 && <span className="practice-trend-bars" aria-hidden="true">
        {points.map((point) => <span key={point.sessionId} style={{ height: `${Math.max(8, Math.round(point.value / maximum * 100))}%` }} />)}
      </span>}
    </button>
    <Dialog fullWidth open={open} onClose={close} aria-labelledby={titleId}>
      <div className="squat-guidance-dialog">
        {source ? <>
          <button type="button" onClick={() => {
            clearSource();
            requestAnimationFrame(() => trendTitle.current?.focus());
          }}>Back to trend</button>
          <h2 id={titleId} tabIndex={-1} ref={sourceTitle}>Source practice</h2>
          <ol className="session-list" aria-label="Selected session">
            <SessionLine key={source.id} session={source} parent={false} fetchImpl={fetchImpl} onSaved={() => {}} initiallyOpen />
          </ol>
        </> : <>
        <h2 id={titleId} tabIndex={-1} ref={trendTitle}>{exercise.name ?? 'Exercise'} practice trend</h2>
        <p>Recorded work from matching sets and sides. Reps come from the keeper. Timer values come from the device.</p>
        {data.state === 'error' && <p>Comparison is unavailable. Connect and try again.</p>}
        {data.state === 'ready' && !rows.length && <p>No compatible starting observation for this version yet.</p>}
        {!!versions.length && <label>Exercise version <select value={version} onChange={(event) => { clearSource(); setVersion(event.target.value); }}>
          <option value={exercise.itemVersion}>Current approved card</option>
          {versions.map((value, index) => <option value={value} key={value}>Other recorded version {index + 1}</option>)}
        </select></label>}
        {rows.map((row) => {
          const baseline = row.baseline;
          const blocked = row.state === 'order-unknown' || row.state === 'incomplete-work';
          const dated = blocked ? [] : row.trend?.points ?? [baseline, row.latest].filter((point): point is Point => !!point)
            .map((point) => ({ date: point.session.date, sessionId: point.session.id, value: point.value }));
          return <section key={`${row.source}:${row.unit}:${row.set}:${row.side}`}>
            <h3>{slotLabel(row)} · {row.source === 'keeper' ? 'keeper entered' : 'timer'}</h3>
            {row.state === 'baseline-incomplete' && <p>The starting source is incomplete.</p>}
            {row.state === 'incomplete-work' && <p>Some work is incomplete. A change is unavailable.</p>}
            {row.state === 'order-unknown' && <p>Session order is uncertain. Latest work is unavailable.</p>}
            {row.state === 'one-point' && <p>One comparable session is recorded.</p>}
            {row.trend?.omitted ? <p>Showing the starting point and the five latest matching practices.</p> : null}
            {!!dated.length && <ol className="practice-trend-sources">
              {dated.map((point, index) => <li key={point.sessionId}><button type="button" onClick={() => void showSource(point.sessionId)}>
                {index === 0 ? 'Starting reference · ' : ''}{point.value} {row.unit} · {point.date}
              </button></li>)}
            </ol>}
            {blocked && baseline && <button type="button" onClick={() => void showSource(baseline.session.id)}>
              Starting reference · {baseline.value} {row.unit} · {baseline.session.date}
            </button>}
          </section>;
        })}
        {sourceStatus && <p role="status">{sourceStatus}</p>}
        </>}
        <button type="button" onClick={close}>Close</button>
      </div>
    </Dialog>
  </>;
}

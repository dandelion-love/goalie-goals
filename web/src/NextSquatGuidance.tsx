import { useEffect, useRef, useState } from 'react';
import Dialog from '@mui/material/Dialog';
import type { HistorySession } from './history';
import { SessionLine } from './SessionHistory';

type Evidence = { status: 'unknown' | 'held' | 'one-qualifying' | 'ready-for-parent'; sources?: { id: string; date: string; title: string }[] };
/** Guidance reflects existing verified decisions; it never changes readiness or approval. */
export function NextSquatGuidance({ fetchImpl = fetch, refresh = 0, held = false, compact = false, onOpenNext }: { fetchImpl?: typeof fetch; refresh?: number; held?: boolean; compact?: boolean; onOpenNext?: (origin: HTMLButtonElement) => void }) {
  const [evidence, setEvidence] = useState<Evidence>({ status: 'unknown' });
  const [cards, setCards] = useState<{ id: string }[] | null>(null);
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState<HistorySession | null>(null);
  const [error, setError] = useState(false);
  const sourceRequest = useRef(0);
  useEffect(() => () => { sourceRequest.current++; }, []);
  useEffect(() => {
    let live = true;
    const options = { credentials: 'same-origin' as const, cache: 'no-store' as const, headers: { 'X-Requested-With': 'XMLHttpRequest' } };
    fetchImpl('/api/history/squat-evidence', options).then((r) => r.ok ? r.json() : Promise.reject()).then((v: Evidence) => { if (live) setEvidence(v); }).catch(() => { if (live) setEvidence({ status: 'unknown' }); });
    fetchImpl('/api/training/collection', options).then((r) => r.ok ? r.json() : Promise.reject()).then((v: { exercises?: unknown }) => { if (live) setCards(Array.isArray(v.exercises) && v.exercises.every((card) => card && typeof card.id === 'string') ? v.exercises as { id: string }[] : null); }).catch(() => { if (live) setCards(null); });
    return () => { live = false; };
  }, [fetchImpl, refresh]);
  async function showSource(id: string) {
    const request = ++sourceRequest.current;
    setSession(null); setError(false);
    try {
      const response = await fetchImpl(`/api/history/sessions/${encodeURIComponent(id)}`, { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Requested-With': 'XMLHttpRequest' } });
      if (!response.ok) throw new Error('unavailable');
      const body = await response.json() as { session?: HistorySession };
      if (!body.session || body.session.id !== id) throw new Error('invalid');
      if (request === sourceRequest.current) setSession(body.session);
    } catch { if (request === sourceRequest.current) setError(true); }
  }
  const sources = evidence.sources ?? [];
  const verified = (evidence.status === 'one-qualifying' && sources.length === 1) || (evidence.status === 'ready-for-parent' && sources.length === 2);
  const approved = cards?.some((c) => c.id === 'squat-to-box-pause') ?? false;
  const isHeld = held || evidence.status === 'held';
  const label = isHeld ? 'Progression on hold' : approved ? 'Paused box squat unlocked' : verified ? evidence.status === 'one-qualifying' ? 'One qualifying session' : 'Ready for parent review' : 'Squat evidence unavailable';
  const content = <>
    {isHeld ? <p>Progression is on hold. Follow the parent-reviewed return before training.</p> : <>
      {verified ? <><p>{evidence.status === 'one-qualifying' ? 'One qualifying squat session is recorded.' : 'Two qualifying squat sessions are recorded for parent review.'}</p><ul>{sources.map((source) => <li key={source.id}><button type="button" onClick={() => void showSource(source.id)}>{source.date}: {source.title}</button></li>)}</ul></> : <p>Qualifying squat evidence is incomplete or unavailable. A parent can inspect recorded sessions.</p>}
      {cards === null ? <p>Paused box squat availability cannot be checked right now.</p> : approved ? <p>Paused box squat is approved and available in the progression library.</p> : <p>Paused box squat is not available. Readiness checks and separate parent approval are required.</p>}
      {approved && onOpenNext && <button type="button" onClick={(event) => { sourceRequest.current++; setOpen(false); onOpenNext(event.currentTarget); }}>Open approved paused box squat</button>}
      {error && <p role="status">Source session unavailable.</p>}
      {session && <ol className="session-list"><SessionLine session={session} parent={false} fetchImpl={fetchImpl} onSaved={() => {}} /></ol>}
    </>}
  </>;
  if (compact) return <div className="squat-guidance-compact"><span role="status">{label}</span><button type="button" onClick={() => setOpen(true)}>Details</button><Dialog open={open} onClose={() => { sourceRequest.current++; setOpen(false); }} aria-labelledby="squat-guidance-title" fullWidth><div className="squat-guidance-dialog"><h2 id="squat-guidance-title">Squat next step</h2>{content}<button type="button" onClick={() => { sourceRequest.current++; setOpen(false); }}>Close</button></div></Dialog></div>;
  return <section aria-label="Squat next step"><h2>Squat next step</h2>{content}</section>;
}

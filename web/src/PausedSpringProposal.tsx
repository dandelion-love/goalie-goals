import { useEffect, useState } from 'react';
import { localDate } from './training';

type Option = { date: string; cardVersion: string; itemVersion: string; content: { detail: string }; cards: { id: string; name: string; itemVersion: string; doseText: string }[] };
/** Parent-only: proposing creates a separate request and does not change the active plan. */
export function PausedSpringProposal({ fetchImpl = fetch, refresh = 0, onSaved }: { fetchImpl?: typeof fetch; refresh?: number; onSaved: () => void }) {
  const [options, setOptions] = useState<Option[] | null>(null);
  const [selected, setSelected] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true; setOptions(null); setSelected('');
    fetchImpl(`/api/training/paused-spring-options?start=${localDate()}`, { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Requested-With': 'XMLHttpRequest' } })
      .then((r) => r.ok ? r.json() : Promise.reject())
      .then((v: { options?: Option[]; held?: boolean }) => { if (live) { setOptions(Array.isArray(v.options) ? v.options : []); setMessage(v.held ? 'Training is on hold; propose this after the return is cleared.' : ''); } })
      .catch(() => { if (live) { setOptions([]); setMessage('Options are unavailable. Connect and try again.'); } });
    return () => { live = false; };
  }, [fetchImpl, refresh]);
  const choice = options?.find((option) => option.date === selected);
  const pauseCard = choice?.cards.find((card) => card.id === 'squat-to-box-pause');
  async function propose() {
    if (!choice || !pauseCard || busy) return;
    setBusy(true); setMessage('');
    try {
      const response = await fetchImpl('/api/training/paused-spring-proposal', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: JSON.stringify({ date: choice.date, cardVersion: pauseCard.itemVersion, sessionVersion: choice.itemVersion }) });
      if (!response.ok) throw new Error('unavailable');
      onSaved();
    } catch { setMessage('This option is no longer available. Refresh the plan and try again.'); }
    finally { setBusy(false); }
  }
  return <section className="card" aria-labelledby="paused-spring-title">
    <h2 id="paused-spring-title">Add paused box squat to practice</h2>
    {options === null ? <p>Checking upcoming practices…</p> : options.length === 0 ? <p>No eligible upcoming Spring legs option is available yet.</p> : <>
      <label>Upcoming Spring legs <select value={selected} onChange={(event) => setSelected(event.target.value)}><option value="">Choose a date</option>{options.map((option) => <option key={option.date} value={option.date}>{option.date}</option>)}</select></label>
      {choice && pauseCard && <><p>{pauseCard.name}: {pauseCard.doseText}.</p><p>{choice.content.detail}</p><p>Saving creates a separate session approval request. The current plan remains in place until approved.</p><button type="button" disabled={busy} onClick={() => void propose()}>Send session for approval</button></>}
    </>}
    {message && <p role="status">{message}</p>}
  </section>;
}

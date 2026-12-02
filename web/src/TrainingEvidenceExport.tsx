import { useRef, useState, type FormEvent } from 'react';
import { Button } from './Interface';
import { localDate } from './training';

type Packet = {
  schemaVersion: number;
  coverage: { from: string; through: string; sessions: number };
  sessions: unknown[];
  comparisons: unknown[];
};

export function TrainingEvidenceExport({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const today = new Date();
  const [from, setFrom] = useState(() => localDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6)));
  const [through, setThrough] = useState(() => localDate(today));
  const [packet, setPacket] = useState<Packet | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const request = useRef(0);

  function changeDate(set: (value: string) => void, value: string) {
    request.current++;
    set(value);
    setPacket(null);
    setBusy(false);
    setError(false);
  }

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const id = ++request.current;
    setPacket(null);
    setBusy(true);
    setError(false);
    try {
      const scope = new URLSearchParams({ from, through });
      const response = await fetchImpl(`/api/history/evidence?${scope}`, {
        credentials: 'same-origin', cache: 'no-store', headers: { 'X-Requested-With': 'XMLHttpRequest' },
      });
      if (!response.ok) throw new Error('evidence request failed');
      const data: Packet = await response.json();
      if (data.schemaVersion !== 1 || data.coverage?.from !== from || data.coverage.through !== through ||
          !Array.isArray(data.sessions) || !Array.isArray(data.comparisons)) throw new Error('invalid evidence packet');
      if (id === request.current) setPacket(data);
    } catch {
      if (id === request.current) setError(true);
    } finally {
      if (id === request.current) setBusy(false);
    }
  }

  function download() {
    if (!packet) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(packet, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `training-evidence-${packet.coverage.from}-to-${packet.coverage.through}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <details className="card starting-reference evidence-export">
    <summary>Export practice evidence</summary>
    <form onSubmit={preview}>
      <label>From <input type="date" value={from} max={through} required onChange={(event) => changeDate(setFrom, event.target.value)} /></label>
      <label>Through <input type="date" value={through} min={from} required onChange={(event) => changeDate(setThrough, event.target.value)} /></label>
      <Button type="submit" disabled={busy || !from || !through || from > through}>{busy ? 'Preparing…' : 'Preview export'}</Button>
    </form>
    {error && <p role="status">The export couldn’t be prepared. Check the dates and try again.</p>}
    {packet && <>
      <p role="status">{packet.coverage.sessions} synced {packet.coverage.sessions === 1 ? 'session' : 'sessions'} · {packet.coverage.from} to {packet.coverage.through}</p>
      <p>Practice still waiting to sync may be missing.</p>
      <details>
        <summary>Inspect JSON</summary>
        <pre>{JSON.stringify(packet, null, 2)}</pre>
      </details>
      <Button onClick={download}>Download JSON</Button>
    </>}
  </details>;
}

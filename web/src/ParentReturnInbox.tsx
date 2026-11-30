import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from './Interface';
import { ParentReturnPanel, type ParentReturnView, type ReturnSessionOption } from './ParentReturnPanel';
import { localDate } from './training';

const HEADERS = { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' };

type Stage = 'technique' | 'part-volume' | 'plan';
type ReturnStatus = {
  state?: 'none' | 'paused' | 'hold' | 'clearance' | 'approval' | 'ready' | 'complete' | 'unavailable' | 'legacy';
  reportKey?: string;
  evidenceId?: string;
  evidenceDate?: string;
  draft?: { id?: string } | null;
  stage?: (ReturnSessionOption & { kind: Stage; approved?: boolean }) | null;
  options?: ReturnSessionOption[];
};

function isOption(value: unknown): value is ReturnSessionOption {
  if (!value || typeof value !== 'object') return false;
  const option = value as Partial<ReturnSessionOption>;
  return typeof option.itemId === 'string' && typeof option.itemVersion === 'string' &&
    typeof option.title === 'string' && typeof option.detail === 'string';
}

function viewOf(status: ReturnStatus, paused: boolean): ParentReturnView {
  if (paused && status.state !== 'clearance' && status.state !== 'paused') return { kind: 'hidden' };
  if (!paused && status.state === 'legacy' && typeof status.reportKey === 'string' && typeof status.evidenceId === 'string' && typeof status.evidenceDate === 'string') return { kind: 'continuation', reportKey: status.reportKey, evidenceId: status.evidenceId, date: status.evidenceDate };
  if (status.state === 'clearance' || (paused && status.state === 'paused') || (!paused && status.state === 'hold' && !status.draft)) {
    return { kind: 'clearance', reportKey: status.reportKey ?? 'return', paused };
  }
  if (status.state === 'complete') return { kind: 'finished' };
  const stage = status.stage;
  if (stage && typeof status.draft?.id === 'string') {
    const kind = stage.kind;
    if (kind !== 'technique' && kind !== 'part-volume' && kind !== 'plan') return { kind: 'hidden' };
    if (status.state === 'ready') {
      if (kind === 'plan') return { kind: 'finished' };
      return { kind: 'waiting', stage: kind, title: stage.title };
    }
    if (status.state === 'approval') {
      const options = Array.isArray(status.options) ? status.options.filter(isOption) : isOption(stage) ? [stage] : [];
      return { kind: 'selection', stage: kind, options };
    }
  }
  return { kind: 'hidden' };
}

export function ParentReturnInbox({
  fetchImpl = fetch, paused, openReportIds, refresh, onChanged, pauseItem,
}: {
  fetchImpl?: typeof fetch;
  paused: boolean;
  openReportIds: string[];
  refresh: number;
  onChanged?: () => void;
  pauseItem: (allowClear: boolean) => ReactNode;
}) {
  const [status, setStatus] = useState<ReturnStatus | null>(null);
  const requestNumber = useRef(0);

  const load = useCallback(async () => {
    const current = ++requestNumber.current;
    try {
      const response = await fetchImpl('/api/return/status', { credentials: 'same-origin', cache: 'no-store' });
      const next: unknown = response.ok ? await response.json() : response.status === 503 ? { state: 'unavailable' } : null;
      if (current === requestNumber.current) setStatus(next && typeof next === 'object' ? next as ReturnStatus : {});
    } catch {
      if (current === requestNumber.current) setStatus({});
    }
  }, [fetchImpl]);

  useEffect(() => {
    void load();
    const refreshOnFocus = () => { void load(); };
    window.addEventListener('focus', refreshOnFocus);
    return () => {
      ++requestNumber.current;
      window.removeEventListener('focus', refreshOnFocus);
    };
  }, [load, paused, refresh]);

  async function write(path: string, data: object) {
    const response = await fetchImpl(path, {
      method: 'POST', credentials: 'same-origin', headers: HEADERS, body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Return decision unavailable');
    await load();
    onChanged?.();
  }

  const view = viewOf(status ?? {}, paused);
  return <>
    {pauseItem(status !== null && status.state !== 'unavailable' && (view.kind !== 'clearance' || !view.paused))}
    {status?.state === 'unavailable' && <p role="status">Training is temporarily unavailable. Please try again later.</p>}
    <ParentReturnPanel
      view={view}
      onClear={(decision) => write('/api/return/clearance', { ...decision, date: localDate(), reportKey: status?.reportKey, openReportIds })}
      onApprove={(stage, option) => write('/api/return/stages/' + stage + '/approve', {
        draftId: status?.draft?.id, itemId: option.itemId, itemVersion: option.itemVersion,
      })}
      onContinue={(reportKey, evidenceId) => write('/api/return/continuation', { reportKey, evidenceId })}
    />
    {view.kind === 'waiting' && <Button onClick={() => void load()}>Refresh return status</Button>}
  </>;
}

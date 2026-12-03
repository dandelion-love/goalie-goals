import { useId, useState } from 'react';
import FormControl from '@mui/material/FormControl';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormLabel from '@mui/material/FormLabel';
import MenuItem from '@mui/material/MenuItem';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import TextField from '@mui/material/TextField';
import { Button } from './Interface';
import { SAVING, SavingAnnouncer, useOneAtATime } from './Saving';

type Stage = 'technique' | 'part-volume' | 'plan';
const STAGE_LABEL: Record<Stage, string> = {
  technique: 'Technique only',
  'part-volume': 'Partial volume',
  plan: 'Regular plan reference session',
};

export interface ReturnSessionOption {
  itemId: string;
  itemVersion: string;
  title: string;
  detail: string;
}

export interface ReturnClearance {
  restDays: number;
  professionalSeen: boolean;
  keeperView: string;
}

export type ParentReturnView =
  | { kind: 'hidden' }
  | { kind: 'clearance'; reportKey: string; paused: boolean }
  | { kind: 'continuation'; reportKey: string; evidenceId: string; date: string }
  | { kind: 'selection'; stage: Stage; options: ReturnSessionOption[] }
  | { kind: 'waiting'; stage: Exclude<Stage, 'plan'>; title: string }
  | { kind: 'finished' };

export function ParentReturnPanel({
  view, onClear, onApprove, onContinue,
}: {
  view: ParentReturnView;
  onClear: (decision: ReturnClearance) => Promise<void>;
  onApprove: (stage: Stage, option: ReturnSessionOption) => Promise<void>;
  onContinue: (reportKey: string, evidenceId: string) => Promise<void>;
}) {
  const heading = useId();
  if (view.kind === 'hidden') return null;
  return (
    <section className="card" aria-labelledby={heading}>
      <h2 id={heading}>Return to training</h2>
      {view.kind === 'clearance' && <ClearanceForm key={view.reportKey} paused={view.paused} save={onClear} />}
      {view.kind === 'continuation' && <ContinuationChoice key={view.reportKey} view={view} save={onContinue} useStages={onClear} />}
      {view.kind === 'selection' && <ApproveStage key={view.stage} stage={view.stage} options={view.options} save={onApprove} />}
      {view.kind === 'waiting' && <p role="status">Waiting for the keeper to complete {view.title}.</p>}
      {view.kind === 'finished' && <p role="status">Return to the regular plan approved.</p>}
    </section>
  );
}

function ContinuationChoice({ view, save, useStages }: { view: Extract<ParentReturnView, { kind: 'continuation' }>; save: (reportKey: string, evidenceId: string) => Promise<void>; useStages: (decision: ReturnClearance) => Promise<void> }) {
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const [staged, setStaged] = useState(false);
  const once = useOneAtATime();
  if (staged) return <ClearanceForm paused={false} save={useStages} />;
  return <div className="pain-form">
    <p>A completed training session on {view.date} was recorded after an earlier clearance. Confirm whether training had already resumed.</p>
    <p>A new report will pause training and require a new return decision.</p>
    {failed && <p role="alert">The decision could not be saved. Refresh and check the current status.</p>}
    <SavingAnnouncer pending={busy} />
    <Button variant="primary" disabled={busy} onClick={() => void once(async () => {
      setBusy(true); setFailed(false);
      try { await save(view.reportKey, view.evidenceId); } catch { setFailed(true); } finally { setBusy(false); }
    })}>{busy ? SAVING : 'Confirm training had resumed'}</Button>
    <Button disabled={busy} onClick={() => setStaged(true)}>Use staged return instead</Button>
  </div>;
}

function ClearanceForm({ paused, save }: { paused: boolean; save: (decision: ReturnClearance) => Promise<void> }) {
  const professional = useId();
  const [restDays, setRestDays] = useState('');
  const [professionalSeen, setProfessionalSeen] = useState('');
  const [keeperView, setKeeperView] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const once = useOneAtATime();
  const days = Number(restDays);
  const valid = restDays !== '' && Number.isSafeInteger(days) && days >= 0 && professionalSeen !== '' && keeperView.trim() !== '';

  return (
    <form className="pain-form" onSubmit={(event) => {
      event.preventDefault();
      if (!valid) return;
      void once(async () => {
        setBusy(true);
        setFailed(false);
        try { await save({ restDays: days, professionalSeen: professionalSeen === 'yes', keeperView: keeperView.trim() }); }
        catch { setFailed(true); }
        finally { setBusy(false); }
      });
    }}>
      <p>Record the clearance details, then approve each return step.</p>
      <TextField label="Rest days taken" type="number" required value={restDays} disabled={busy}
        onChange={(event) => setRestDays(event.target.value)} slotProps={{ htmlInput: { min: 0, step: 1 } }} />
      <FormControl required disabled={busy}>
        <FormLabel id={professional}>Was a health professional seen?</FormLabel>
        <RadioGroup row aria-labelledby={professional} value={professionalSeen} onChange={(event) => setProfessionalSeen(event.target.value)}>
          <FormControlLabel value="yes" control={<Radio />} label="Yes" />
          <FormControlLabel value="no" control={<Radio />} label="No" />
        </RadioGroup>
      </FormControl>
      <TextField label="Keeper’s view" multiline minRows={2} required value={keeperView} disabled={busy}
        onChange={(event) => setKeeperView(event.target.value)} slotProps={{ htmlInput: { maxLength: 500 } }} />
      {failed && <p role="alert">The clearance could not be saved. Refresh and try again.</p>}
      <SavingAnnouncer pending={busy} />
      <Button type="submit" variant="primary" disabled={busy || !valid}>{busy ? SAVING : paused ? 'Clear the pause' : 'Save clearance details'}</Button>
    </form>
  );
}

const sessionKey = (session: ReturnSessionOption) => JSON.stringify([session.itemId, session.itemVersion]);

function ApproveStage({ stage, options, save }: {
  stage: Stage;
  options: ReturnSessionOption[];
  save: (stage: Stage, option: ReturnSessionOption) => Promise<void>;
}) {
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const once = useOneAtATime();
  const selected = options.length === 1 ? options[0] : options.find((option) => sessionKey(option) === choice);
  return (
    <div className="pain-form">
      <h3>{STAGE_LABEL[stage]}</h3>
      {options.length === 0 && <p role="status">No reviewed session is available for this step. Training stays on hold.</p>}
      {options.length > 1 && <TextField select label="Reviewed session" disabled={busy}
        value={selected ? sessionKey(selected) : ''} onChange={(event) => setChoice(event.target.value)}>
        <MenuItem value="">Choose a session</MenuItem>
        {options.map((option) => <MenuItem key={sessionKey(option)} value={sessionKey(option)}>{option.title}</MenuItem>)}
      </TextField>}
      {selected && <>
        <p><strong>{selected.title}</strong></p>
        <p>{selected.detail}</p>
        {failed && <p role="alert">The step could not be approved. Refresh to check the current return plan.</p>}
        <SavingAnnouncer pending={busy} />
        <Button variant="primary" disabled={busy} onClick={() => void once(async () => {
          setBusy(true);
          setFailed(false);
          try { await save(stage, selected); }
          catch { setFailed(true); }
          finally { setBusy(false); }
        })}>{busy ? SAVING : stage === 'plan' ? 'Approve regular plan' : 'Approve this session'}</Button>
      </>}
    </div>
  );
}

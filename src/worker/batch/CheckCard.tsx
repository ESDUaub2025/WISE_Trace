// One check of the procedure, recorded in place on a batch page (docs/BATCH_STAGES_SPEC.md 4.7).
// A failed check becomes a problem; the worker says what was done and checks again (project lead, D4).
import { useState } from 'react';
import { AlertTriangle, BellRing, Check, CircleDashed, Clock } from 'lucide-react';
import { saveAction, type Row, type Snapshot } from '../../lib/data';
import type { Checkpoint, Identity, Lot } from '../../lib/domain';
import { lotConfig } from '../../lib/schedules';
import { checkpointPayload, outOfRange } from '../../simple/payloads';
import { NumberInput } from '../../simple/ui';
import { useText } from '../../simple/text';
import { fileTesting } from '../../testing/file-mode';
import { useWorkerText, type WorkerWord } from '../copy';
import { dateText } from '../model';
import { checkState, dailyChecks, doneToday, isCritical } from './phases';

export type SavedRefresh = (savedId?: string) => Promise<Snapshot>;
export interface BatchProps {
  data: Snapshot;
  identity: Identity;
  refresh: SavedRefresh;
}

/** Runs one save at a time and shows its refusal in words. */
export function useRun() {
  const { error: errorText } = useText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(save: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await save();
      return true;
    } catch (e) {
      setError(errorText(e instanceof Error ? e.message : 'error'));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, setError, run };
}

const fixes = ['cleaned', 'covered', 'replaced', 'moved', 'other'] as const;

export function CheckCard({
  data,
  lot,
  checkpoint,
  identity,
  refresh,
  readOnly,
}: BatchProps & { lot: Lot; checkpoint: Checkpoint; readOnly?: boolean }) {
  const { w, arabic } = useWorkerText();
  const state = checkState(data, lot, checkpoint);
  const label = arabic ? checkpoint.label.ar : checkpoint.label.en;
  const repeating = !!checkpoint.interval_hours || !!checkpoint.log;
  const [again, setAgain] = useState(false);
  const [fix, setFix] = useState<(typeof fixes)[number] | null>(null);
  const [fixWords, setFixWords] = useState('');
  const [stillWrong, setStillWrong] = useState(false);
  const { busy, error, run } = useRun();
  const config = lotConfig(data, lot);

  // A daily job of the batch's current stage (kneading, the drying temperature): done today, or still to do.
  const daily = !readOnly && lot.stage === checkpoint.stage && dailyChecks[checkpoint.stage] === checkpoint.key;
  const today = daily ? doneToday(state) : false;

  async function record(values: CheckValues) {
    const fixing = state.problem;
    let passed = values.allOk;
    const ok = await run(async () => {
      const payload = checkpointPayload(lot, checkpoint, { ...values, note: fixing ? fixWords.trim() : '' });
      passed = payload.values.all_ok;
      await refresh(await saveAction(identity, config, 'checkpoint', payload));
      // The recheck passed: the problem closes with what was done (the system rechecked it first).
      if (fixing && passed && fix) {
        const words = w(`fix_${fix}` as WorkerWord);
        await refresh(
          await saveAction(identity, config, 'testing_resolve', {
            lot_id: lot.id,
            definition_key: checkpoint.key,
            corrective_action: fix,
            reason: fixWords.trim() ? `${words}: ${fixWords.trim()}` : words,
            test_only: true,
          }),
        );
      }
    });
    if (ok) {
      setAgain(false);
      setStillWrong(fixing && !passed);
      if (passed) {
        setFix(null);
        setFixWords('');
      }
    }
  }

  const status = state.problem ? (
    <span className="b-badge b-badge-problem">
      <AlertTriangle size={16} />
      {w('needsFixing')}
    </span>
  ) : state.latest ? (
    state.passed ? (
      <span className="b-badge b-badge-ok">
        <Check size={16} />
        {w('ok')}
      </span>
    ) : (
      <span className="b-badge b-badge-problem">{w('notRight')}</span>
    )
  ) : (
    <span className="b-badge">
      <CircleDashed size={16} />
      {w('notRecorded')}
    </span>
  );
  // A repeating check is always open for its next entry; a one-off one once it is recorded is only redone on request.
  const showForm = !readOnly && (state.problem ? !!fix : repeating || !state.latest || again);
  const fixReady = fix && (fix !== 'other' || fixWords.trim().length >= 3);
  // A check that falls due as a step starts is "due now", not late; it is overdue an hour after its time.
  const behind = state.dueAt ? Date.now() - Date.parse(state.dueAt) : -1;
  const late = behind > 3600000 ? 'overdue' : behind >= 0 ? 'now' : undefined;
  return (
    <section
      className={`b-card ${state.problem ? 'b-card-problem' : daily && !today ? 'b-card-due' : ''}`}
      aria-labelledby={`check-${checkpoint.key}`}
    >
      <header className="b-card-head">
        <h3 id={`check-${checkpoint.key}`}>
          {label}
          {isCritical(checkpoint) && <span className="b-critical">!</span>}
        </h3>
        {/* A daily check says where it stands for today just below; the general badge would repeat it. */}
        {(!daily || state.problem) && status}
      </header>
      {daily && (
        <p className={`b-today ${today ? 'b-today-done' : ''}`}>
          {today ? <Check size={16} aria-hidden="true" /> : <BellRing size={16} aria-hidden="true" />}
          {w(today ? 'doneTodayNote' : 'notDoneToday')}
        </p>
      )}
      {state.dueAt && !readOnly && !daily && (
        <p className={`b-due ${late === 'overdue' ? 'b-overdue' : ''}`}>
          <Clock size={16} />
          {late === 'overdue'
            ? w('overdueShort')
            : late === 'now'
              ? w('dueNow')
              : w('dueTime').replace('{{time}}', dateText(state.dueAt, arabic, true))}
        </p>
      )}
      {state.records.length > 0 && (repeating || state.problem) && (
        <ol className="b-log" aria-label={w('earlier')}>
          {state.records.slice(-5).map((r) => {
            const payload = (r.payload ?? {}) as Record<string, unknown>;
            const ok = payload.all_ok !== false;
            const option = checkpoint.options?.find((o) => o.key === payload.choice);
            const value =
              typeof payload.value === 'number'
                ? `${payload.value} ${checkpoint.unit ?? ''}`
                : option
                  ? arabic
                    ? option.label.ar
                    : option.label.en
                  : '';
            return (
              <li key={String(r.id)} className={ok ? '' : 'b-log-bad'}>
                {ok ? <Check size={15} /> : <AlertTriangle size={15} />}
                {dateText(r.observed_at, arabic, true)}
                {value && (
                  <>
                    {' · '}
                    <bdi dir="ltr">{value}</bdi>
                  </>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {!repeating && state.latest && !state.problem && !again && (
        <p className="b-meta">
          {checkpoint.response_type === 'choice' && <ChoiceText checkpoint={checkpoint} record={state.latest} />}
          {dateText(state.latest.observed_at, arabic, true)}
          {!readOnly && (
            <button className="w-text" onClick={() => setAgain(true)}>
              {w('checkAgain')}
            </button>
          )}
        </p>
      )}
      {state.problem && !readOnly && (
        <fieldset className="b-fix">
          <legend>{w('fixTitle')}</legend>
          <div className="b-chips">
            {fixes.map((option) => (
              <button key={option} type="button" aria-pressed={fix === option} onClick={() => setFix(option)}>
                {w(`fix_${option}` as WorkerWord)}
              </button>
            ))}
          </div>
          {fix && (
            <label className="w-field">
              {w('fixWords')}
              <textarea rows={2} value={fixWords} onChange={(e) => setFixWords(e.target.value)} maxLength={500} />
            </label>
          )}
        </fieldset>
      )}
      {stillWrong && state.problem && <p className="w-error">{w('stillNotRight')}</p>}
      {showForm && (state.problem ? fixReady : true) && (
        // The recheck is the same check again: what was done is above, the result is recorded as usual.
        <CheckForm checkpoint={checkpoint} busy={busy} onSave={(values) => void record(values)} />
      )}
      {error && (
        <p className="w-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

type CheckValues = { value?: number; choice?: string; allOk: boolean; checklist?: Record<string, boolean> };

/** The answer of a choice check ("In the sun · "), in the reader's language. */
function ChoiceText({ checkpoint, record }: { checkpoint: Checkpoint; record: Row }) {
  const { arabic } = useWorkerText();
  const choice = ((record.payload ?? {}) as Record<string, unknown>).choice;
  const option = checkpoint.options?.find((o) => o.key === choice);
  return option ? <b>{`${arabic ? option.label.ar : option.label.en} · `}</b> : null;
}

function CheckForm({
  checkpoint,
  busy,
  onSave,
}: {
  checkpoint: Checkpoint;
  busy: boolean;
  onSave: (values: CheckValues) => void;
}) {
  const { w, arabic } = useWorkerText();
  const { t } = useText();
  const items = checkpoint.checklist_items ?? [];
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [value, setValue] = useState<number | undefined>();
  if (fileTesting && checkpoint.required_photo) return <p className="w-notice">{w('unavailablePhoto')}</p>;
  if (items.length) {
    const ticked = items.filter((i) => ticks[i.key]).length;
    return (
      <div className="b-form">
        <div className="b-ticks">
          {items.map((item) => (
            <label key={item.key} className="s-toggle">
              <input
                type="checkbox"
                checked={ticks[item.key] ?? false}
                onChange={(e) => setTicks((c) => ({ ...c, [item.key]: e.target.checked }))}
              />
              <span>{arabic ? item.label.ar : item.label.en}</span>
            </label>
          ))}
        </div>
        <div className="b-buttons">
          <button
            className="w-primary"
            disabled={busy}
            onClick={() => onSave({ allOk: true, checklist: Object.fromEntries(items.map((i) => [i.key, true])) })}
          >
            <Check size={20} />
            {w('allOkShort')}
          </button>
          {/* Unticked items are recorded as not right. */}
          <button
            className="w-secondary"
            disabled={busy || ticked === items.length}
            onClick={() =>
              onSave({ allOk: false, checklist: Object.fromEntries(items.map((i) => [i.key, !!ticks[i.key]])) })
            }
          >
            {w('somethingWrong')}
          </button>
        </div>
      </div>
    );
  }
  if (checkpoint.response_type === 'choice')
    return (
      <div className="b-chips b-choice" role="group" aria-label={arabic ? checkpoint.label.ar : checkpoint.label.en}>
        {(checkpoint.options ?? []).map((option) => (
          <button key={option.key} disabled={busy} onClick={() => onSave({ choice: option.key, allOk: true })}>
            {arabic ? option.label.ar : option.label.en}
          </button>
        ))}
      </div>
    );
  if (checkpoint.response_type === 'boolean')
    return (
      <div className="b-buttons">
        <button className="w-primary" disabled={busy} onClick={() => onSave({ allOk: true })}>
          <Check size={20} />
          {checkpoint.required ? w('ok') : w('doneToday')}
        </button>
        {checkpoint.required && (
          <button className="w-secondary" disabled={busy} onClick={() => onSave({ allOk: false })}>
            {w('notRight')}
          </button>
        )}
      </div>
    );
  const outside = outOfRange(checkpoint, value);
  return (
    <div className="b-form">
      <NumberInput
        label={arabic ? checkpoint.label.ar : checkpoint.label.en}
        unit={checkpoint.unit}
        value={value}
        onChange={setValue}
        autoFocus={false}
        warn={outside}
        hint={
          checkpoint.min !== undefined || checkpoint.max !== undefined
            ? t('safeRange', { min: checkpoint.min ?? '', max: checkpoint.max ?? '', unit: checkpoint.unit ?? '' })
            : undefined
        }
      />
      <button
        className="w-primary"
        disabled={busy || value === undefined || !Number.isFinite(value)}
        onClick={() => onSave({ value, allOk: !outside })}
      >
        {w('saveReading')}
      </button>
    </div>
  );
}

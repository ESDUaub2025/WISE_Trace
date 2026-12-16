// Finishing a whey delivery: what happened to whatever is left (PRD FR-WHY-13, FR-ALC-07).
// Rejected whey, whey past its use-by time and leftovers otherwise stay "in stock" forever.
import { useState } from 'react';
import { saveAction } from '../lib/data';
import { lotConfig } from '../lib/schedules';
import type { PipelineProps } from '../simple/flow';
import { Choices, Done, Step } from '../simple/ui';

import { useText } from '../simple/text';
import { useWorkerText } from './copy';
import { useWorkerNames } from './status';

const outcomes = [
  { value: 'disposed', picture: '🗑️', key: 'closeDisposed' },
  { value: 'diverted', picture: '🐐', key: 'closeDiverted' },
  { value: 'lost', picture: '💧', key: 'closeLost' },
] as const;

export function CloseLot(props: PipelineProps) {
  const { w } = useWorkerText();
  const { t } = useText();
  const name = useWorkerNames();
  const lot = props.data.lots.find((l) => l.id === props.lotId);
  const [kind, setKind] = useState<string | undefined>();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [saved, setSaved] = useState(false);
  if (saved) return <Done title={w('closeSaved')} onHome={props.onCompleted ?? props.onClose} />;
  const left = lot?.available ?? 0;
  if (!lot || lot.state === 'closed' || left <= 0)
    return (
      <Step title={w('closeTitle')} onClose={props.onClose}>
        <p className="s-lead">{t('nothingDue')}</p>
      </Step>
    );
  async function save() {
    setBusy(true);
    setError('');
    try {
      const label = w(outcomes.find((o) => o.value === kind)!.key);
      const id = await saveAction(props.identity, lotConfig(props.data, lot), 'material_disposition', {
        lot_id: lot!.id,
        kind,
        quantity: left,
        unit: lot!.unit,
        method: note.trim(),
        destination: kind === 'diverted' ? note.trim() || label : '',
        reason: note.trim() || label,
        close_lot: true,
      });
      await props.onSaved(id);
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Step
      title={w('closeTitle')}
      onClose={props.onClose}
      busy={busy}
      error={error}
      action={{ label: w('closeSave'), disabled: !kind, onClick: save }}
    >
      <p className="s-meta">{name(lot)}</p>
      <p className="s-lead">{w('closeLeft').replace('{{left}}', `${left} ${lot.unit}`)}</p>
      <Choices
        label={w('closeTitle')}
        value={kind}
        onChange={setKind}
        options={outcomes.map((o) => ({ value: o.value, label: w(o.key), picture: o.picture }))}
      />
      <label className="w-field">
        {w('closeNote')}
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
      </label>
    </Step>
  );
}

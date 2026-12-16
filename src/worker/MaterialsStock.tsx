// The rest of the stock: what kishk is made from (bulgur, salt…) and what it is packed and labelled with. Each item
// shows how much is left of what arrived, can be topped up in one tap, and can be counted again when the shelf and
// the app disagree (used for labels, broken jars, spilt salt). Counting again only ever lowers the amount: more
// stock is recorded as a delivery, so it keeps its date.
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, CircleCheck, CircleDashed, Plus, RefreshCw, TriangleAlert } from 'lucide-react';
import { saveAction } from '../lib/data';
import { parseTypedNumber } from '../lib/format';
import { itemName, materialStock, runningLow, takeOut, type MaterialStock } from '../lib/materials';
import { lotConfig } from '../lib/schedules';
import { useRun, type BatchProps } from './batch/CheckCard';
import { useWorkerText, type WorkerWord } from './copy';
import { materialIcon } from './materialIcons';
import { unitText } from './model';
import { StatusChip, type Status } from './status';

const kinds = ['measurement_difference', 'lost'] as const;
type Kind = (typeof kinds)[number];
const kindWords: Record<Kind, WorkerWord> = { measurement_difference: 'countFewer', lost: 'countLost' };

function useAmount() {
  const { w, arabic } = useWorkerText();
  return {
    number: (value: number) => new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }).format(value),
    unit: (unit: string) => unitText(unit, arabic, w('pieces')),
  };
}

export function MaterialsStock(props: BatchProps) {
  const { w } = useWorkerText();
  const stock = materialStock(props.data.lots, props.data.config);
  const groups = [
    { key: 'ingredients', title: w('ingredientsGroup'), items: stock.filter((s) => s.item.kind === 'ingredient') },
    { key: 'packing', title: w('packingGroup'), items: stock.filter((s) => s.item.kind !== 'ingredient') },
  ];
  return (
    <>
      {groups.map((group) => (
        <section key={group.key} className="w-section" id={`stock-${group.key}`} aria-labelledby={`h-${group.key}`}>
          <h2 id={`h-${group.key}`}>{group.title}</h2>
          <ul className="b-card m-rows">
            {group.items.map((s) => (
              <MaterialRow key={s.item.key} {...props} stock={s} />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function MaterialRow({ data, identity, refresh, stock }: BatchProps & { stock: MaterialStock }) {
  const { w, arabic } = useWorkerText();
  const navigate = useNavigate();
  const amount = useAmount();
  const [counting, setCounting] = useState(false);
  const [note, setNote] = useState('');
  const { item, available, received } = stock;
  const Icon = materialIcon(item);
  const name = itemName(item, arabic);
  const status: Status =
    available <= 0
      ? { tone: 'idle', Icon: CircleDashed, text: w('noneInStock') }
      : runningLow(stock)
        ? { tone: 'warn', Icon: TriangleAlert, text: w('runningLow') }
        : { tone: 'ok', Icon: CircleCheck, text: w('inStock') };
  const share = received > 0 ? Math.min(1, available / received) : 0;
  return (
    <li className={`m-row m-row-${status.tone}`}>
      <div className="m-row-head">
        <span className={`m-item-icon m-${item.kind}`} aria-hidden="true">
          <Icon size={22} />
        </span>
        <span className="m-row-name">
          <b>{name}</b>
          <StatusChip status={status} />
        </span>
        <span className="m-row-amount">
          <b key={available} className="b-bump">
            {amount.number(available)}
          </b>
          <small>{amount.unit(item.unit)}</small>
        </span>
      </div>
      {received > 0 && (
        <div className={`m-meter m-meter-${status.tone}`} aria-hidden="true">
          <i style={{ inlineSize: `${share * 100}%` }} />
        </div>
      )}
      {note && (
        <p className="b-saved-note" role="status">
          <Check size={18} aria-hidden="true" />
          {note}
        </p>
      )}
      <div className="m-row-actions">
        <button
          className="w-secondary"
          aria-label={`${w('addMore')}: ${name}`}
          onClick={() =>
            void navigate(`/prepare?section=materials&item=${encodeURIComponent(item.key)}&return=%2Fstock`)
          }
        >
          <Plus size={18} />
          {w('addMore')}
        </button>
        {available > 0 && (
          <button
            className="w-text"
            aria-expanded={counting}
            aria-label={`${w('countAgain')}: ${name}`}
            onClick={() => {
              setNote('');
              setCounting(!counting);
            }}
          >
            <RefreshCw size={18} />
            {w('countAgain')}
          </button>
        )}
      </div>
      {counting && (
        <CountAgain
          data={data}
          identity={identity}
          refresh={refresh}
          stock={stock}
          onDone={(left) => {
            setCounting(false);
            if (left !== undefined)
              setNote(w('countSaved').replace('{{value}}', `${amount.number(left)} ${amount.unit(item.unit)}`));
          }}
        />
      )}
    </li>
  );
}

function CountAgain({
  data,
  identity,
  refresh,
  stock,
  onDone,
}: BatchProps & { stock: MaterialStock; onDone: (left?: number) => void }) {
  const { w } = useWorkerText();
  const amount = useAmount();
  const [typed, setTyped] = useState('');
  const [kind, setKind] = useState<Kind>('measurement_difference');
  const { busy, error, run } = useRun();
  const now = parseTypedNumber(typed);
  const whole = stock.item.unit === 'unit';
  const valid = now !== undefined && now >= 0 && (!whole || Number.isInteger(now)) && now < stock.available;
  const more = now !== undefined && now > stock.available;
  async function save() {
    const parts = takeOut(stock, Math.round((stock.available - now!) * 1000) / 1000);
    if (!parts) return;
    const ok = await run(async () => {
      for (const part of parts)
        await refresh(
          await saveAction(identity, lotConfig(data, part.lot), 'material_disposition', {
            lot_id: part.lot.id,
            kind,
            quantity: part.quantity,
            unit: part.lot.unit,
            method: '',
            destination: '',
            reason: w(kindWords[kind]),
            close_lot: part.close,
          }),
        );
    });
    if (ok) onDone(now);
  }
  const id = `count-${stock.item.key}`;
  return (
    <div className="b-form m-count">
      <label htmlFor={id}>{w('countNow')}</label>
      <span className="m-amount-field">
        <input
          id={id}
          type="text"
          inputMode={whole ? 'numeric' : 'decimal'}
          dir="ltr"
          autoComplete="off"
          placeholder={amount.number(stock.available)}
          value={typed}
          aria-invalid={typed !== '' && !valid}
          onChange={(e) => setTyped(e.target.value)}
        />
        <span>{amount.unit(stock.item.unit)}</span>
      </span>
      {more && <p className="b-meta">{w('countMoreNote')}</p>}
      <p className="m-why" id={`${id}-why`}>
        {w('whyLess')}
      </p>
      <div className="m-kinds m-kinds-two" role="group" aria-labelledby={`${id}-why`}>
        {kinds.map((k) => (
          <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
            {w(kindWords[k])}
          </button>
        ))}
      </div>
      {error && (
        <p className="w-error" role="alert">
          {error}
        </p>
      )}
      <div className="b-buttons">
        <button className="w-primary" disabled={busy || !valid} onClick={() => void save()}>
          {w('save')}
        </button>
        <button className="w-secondary" disabled={busy} onClick={() => onDone()}>
          {w('cancel')}
        </button>
      </div>
    </div>
  );
}

// The rest of the stock: what kishk is made from (bulgur, salt…) and what it is packed and labelled with. Each item
// shows how much is left of what arrived, can be topped up in one tap, and can be counted again when the shelf and
// the app disagree (used for labels, broken jars, spilt salt). Counting again only ever lowers the amount: more
// stock is recorded as a delivery, so it keeps its date.
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CalendarClock,
  Check,
  CircleCheck,
  CircleDashed,
  Milk,
  PackagePlus,
  Plus,
  RefreshCw,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { saveAction, type Snapshot } from '../lib/data';
import type { Lot } from '../lib/domain';
import { parseTypedNumber } from '../lib/format';
import {
  addMoney,
  expiresSoon,
  isMaterial,
  itemName,
  materialName,
  materialStock,
  roundMoney,
  runningLow,
  stockValue,
  takeOut,
  type Currency,
  type MaterialStock,
  type Money,
} from '../lib/materials';
import { lotConfig } from '../lib/schedules';
import { usableWhey } from '../simple/payloads';
import { useRun, type BatchProps } from './batch/CheckCard';
import { useWorkerText, type WorkerWord } from './copy';
import { materialIcon } from './materialIcons';
import { dateText, unitText } from './model';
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

/** "$12.40" or "1,500,000 LBP": money the way it is written in Lebanon, digits left to right in either language. */
export function moneyText(currency: Currency, amount: number) {
  const value = new Intl.NumberFormat('en-GB', {
    minimumFractionDigits: currency === 'USD' ? 2 : 0,
    maximumFractionDigits: currency === 'USD' ? 2 : 0,
  }).format(roundMoney(currency, amount));
  return currency === 'USD' ? `$${value}` : `${value} LBP`;
}
export const moneyList = (money: Money) =>
  (Object.entries(money) as [Currency, number][]).map(([c, v]) => moneyText(c, v)).join(' · ');

export function MaterialsStock(props: BatchProps) {
  const { w } = useWorkerText();
  const navigate = useNavigate();
  const stock = materialStock(props.data.lots, props.data.config);
  const groups = [
    { key: 'ingredients', title: w('ingredientsGroup'), items: stock.filter((s) => s.item.kind === 'ingredient') },
    { key: 'packing', title: w('packingGroup'), items: stock.filter((s) => s.item.kind !== 'ingredient') },
  ];
  return (
    <>
      <section className="w-section m-inventory" aria-labelledby="h-inventory">
        <h2 id="h-inventory">{w('inventory')}</h2>
        <p className="b-meta">{w('inventoryNote')}</p>
        <div className="m-receive">
          <button className="w-primary" onClick={() => void navigate('/prepare?section=materials')}>
            <PackagePlus size={20} />
            {w('receiveItems')}
          </button>
          <button className="w-secondary" onClick={() => void navigate('/receive')}>
            <Milk size={20} />
            {w('receive')}
          </button>
        </div>
      </section>
      {groups.map((group) => (
        <section key={group.key} className="w-section" id={`stock-${group.key}`} aria-labelledby={`h-${group.key}`}>
          <h2 id={`h-${group.key}`}>{group.title}</h2>
          <ul className="b-card m-rows">
            {group.key === 'ingredients' && <WheyRow data={props.data} />}
            {group.items.map((s) => (
              <MaterialRow key={s.item.key} {...props} stock={s} />
            ))}
          </ul>
        </section>
      ))}
      <Purchases data={props.data} />
    </>
  );
}

/** Whey is received on its own page, with its readings, but it is part of what is in stock. */
function WheyRow({ data }: { data: Snapshot }) {
  const { w } = useWorkerText();
  const navigate = useNavigate();
  const amount = useAmount();
  const whey = usableWhey(data, new Date());
  const available = Math.round(whey.reduce((sum, l) => sum + (l.available ?? 0), 0) * 100) / 100;
  const status: Status =
    available > 0
      ? { tone: 'ok', Icon: CircleCheck, text: w('readyToUse') }
      : { tone: 'idle', Icon: CircleDashed, text: w('noneInStock') };
  return (
    <li className={`m-row m-row-${status.tone}`}>
      <div className="m-row-head">
        <span className="m-item-icon m-ingredient" aria-hidden="true">
          <Milk size={22} />
        </span>
        <span className="m-row-name">
          <b>{w('wheyTitle')}</b>
          <StatusChip status={status} />
        </span>
        <span className="m-row-amount">
          <b key={available} className="b-bump">
            {amount.number(available)}
          </b>
          <small>{amount.unit('kg')}</small>
        </span>
      </div>
      <p className="m-expiry">{w('wheyKeeps')}</p>
      <div className="m-row-actions">
        <button
          className="w-secondary"
          aria-label={`${w('addMore')}: ${w('wheyTitle')}`}
          onClick={() => void navigate('/receive')}
        >
          <Plus size={18} />
          {w('addMore')}
        </button>
      </div>
    </li>
  );
}

/** What arrived lately, from whom, at what price, and whether it was accepted; with what was spent this month. */
function Purchases({ data }: { data: Snapshot }) {
  const { w, arabic } = useWorkerText();
  const amount = useAmount();
  const deliveries = data.lots
    .filter((l) => isMaterial(l) || l.type === 'whey')
    .sort((a, b) => b.observed_at.localeCompare(a.observed_at));
  if (!deliveries.length) return null;
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Beirut' }).format(new Date()).slice(0, 7);
  const spent: Money = {};
  for (const lot of deliveries) {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Beirut' }).format(new Date(lot.observed_at));
    const total = Number(lot.facts.price_total);
    // A rejected delivery goes back to the supplier, so it is not counted as spent.
    if (
      lot.state !== 'rejected' &&
      day.startsWith(month) &&
      Number.isFinite(total) &&
      ['USD', 'LBP'].includes(String(lot.facts.currency))
    )
      addMoney(spent, lot.facts.currency as Currency, total);
  }
  const worth = stockValue(data.lots);
  const supplier = (lot: Lot) => data.suppliers.find((s) => s.id === lot.supplier_id)?.name;
  return (
    <section className="w-section" id="stock-purchases" aria-labelledby="h-purchases">
      <h2 id="h-purchases">{w('purchases')}</h2>
      <dl className="b-totals m-money">
        <div>
          <dt>{w('spentThisMonth')}</dt>
          <dd>
            <bdi dir="ltr">{moneyList(spent) || moneyText('USD', 0)}</bdi>
          </dd>
        </div>
        <div>
          <dt>{w('stockWorth')}</dt>
          <dd>
            <bdi dir="ltr">{moneyList(worth) || moneyText('USD', 0)}</bdi>
          </dd>
        </div>
      </dl>
      <ul className="b-card b-inputs m-purchases">
        {deliveries.slice(0, 10).map((lot) => {
          const rejected = lot.state === 'rejected';
          const total = Number(lot.facts.price_total);
          const priced = Number.isFinite(total) && ['USD', 'LBP'].includes(String(lot.facts.currency));
          const from = supplier(lot);
          return (
            <li key={lot.id} className={rejected ? 'm-purchase-rejected' : ''}>
              <span>
                <b>
                  {amount.number(lot.initial_quantity ?? 0)} {amount.unit(lot.unit)}{' '}
                  {lot.type === 'whey' ? w('wheyTitle') : materialName(lot, arabic)}
                </b>
                <small>
                  {[from, dateText(lot.observed_at, arabic)].filter(Boolean).join(' · ')}
                  {rejected && ` · ${w('rejected')}`}
                </small>
              </span>
              {priced && (
                <b>
                  <bdi dir="ltr">{moneyText(lot.facts.currency as Currency, total)}</bdi>
                </b>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function MaterialRow({ data, identity, refresh, stock }: BatchProps & { stock: MaterialStock }) {
  const { w, arabic } = useWorkerText();
  const navigate = useNavigate();
  const amount = useAmount();
  const [counting, setCounting] = useState(false);
  const [note, setNote] = useState('');
  const { item, available, received, expiredAmount, nextExpiry } = stock;
  const Icon = materialIcon(item);
  const name = itemName(item, arabic);
  const soon = expiresSoon(nextExpiry);
  const status: Status =
    available <= 0
      ? expiredAmount > 0
        ? { tone: 'bad', Icon: TriangleAlert, text: w('expired') }
        : { tone: 'idle', Icon: CircleDashed, text: w('noneInStock') }
      : runningLow(stock)
        ? { tone: 'warn', Icon: TriangleAlert, text: w('runningLow') }
        : soon
          ? { tone: 'warn', Icon: CalendarClock, text: w('expiresSoon') }
          : { tone: 'ok', Icon: CircleCheck, text: w('inStock') };
  const throwAway = useRun();
  async function discard() {
    await throwAway.run(async () => {
      for (const lot of stock.expired)
        await refresh(
          await saveAction(identity, lotConfig(data, lot), 'material_disposition', {
            lot_id: lot.id,
            kind: 'disposed',
            quantity: lot.available,
            unit: lot.unit,
            method: '',
            destination: '',
            reason: w('expired'),
            close_lot: true,
          }),
        );
      setNote(w('thrownAway', { value: `${amount.number(expiredAmount)} ${amount.unit(item.unit)}` }));
    });
  }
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
      {nextExpiry && available > 0 && (
        <p className={`m-expiry ${soon ? 'm-expiry-soon' : ''}`}>
          <CalendarClock size={16} aria-hidden="true" />
          {w('useBy', { date: dateText(`${nextExpiry}T12:00:00Z`, arabic) })}
        </p>
      )}
      {expiredAmount > 0 && (
        <div className="m-expired">
          <p>
            <TriangleAlert size={16} aria-hidden="true" />
            {w('expiredAmount', { value: `${amount.number(expiredAmount)} ${amount.unit(item.unit)}` })}
          </p>
          <button className="w-secondary" disabled={throwAway.busy} onClick={() => void discard()}>
            <Trash2 size={18} />
            {w('throwAway')}
          </button>
          {throwAway.error && (
            <p className="w-error" role="alert">
              {throwAway.error}
            </p>
          )}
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

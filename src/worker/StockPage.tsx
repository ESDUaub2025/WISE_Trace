// Stock (docs/BATCH_STAGES_SPEC.md 4.9): jars left per batch with their best-before, and "Jars out" with how many and
// where they went. No prices and no customers: sales and distribution come later (project lead, D5).
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  CalendarClock,
  Check,
  Clock,
  Gift,
  Minus,
  PackageOpen,
  PackageX,
  Plus,
  QrCode,
  Scale,
  ShoppingBag,
  Utensils,
} from 'lucide-react';
import { saveAction, type Snapshot } from '../lib/data';
import type { Lot } from '../lib/domain';
import { lotConfig } from '../lib/schedules';

import { useWorkerText, type WorkerWord } from './copy';
import { dateText, unitText } from './model';
import { useRun, type BatchProps } from './batch/CheckCard';
import { StatusChip, useWorkerNames } from './status';
import { MaterialsStock } from './MaterialsStock';
import { jarCode } from '../lib/stickers';
import './batch/batch.css';

const reasons = ['sold', 'given', 'used', 'damaged'] as const;
type Reason = (typeof reasons)[number];
const gone = ['rejected', 'closed', 'recalled', 'withdrawn'];
const soonDays = 30;
const reasonIcons = { sold: ShoppingBag, given: Gift, used: Utensils, damaged: PackageX } as const;

const sizeOf = (lot: Lot) => Number(lot.facts.size_kg) || 0;
const batchOf = (data: Snapshot, lot: Lot) => {
  const id = data.packaging.find((p) => p.lot_id === lot.id)?.batch_id;
  return data.lots.find((l) => l.id === id);
};
function expiry(lot: Lot, now = Date.now()) {
  if (!lot.expires_at) return undefined;
  const left = Date.parse(lot.expires_at) - now;
  return left <= 0 ? 'expired' : left < soonDays * 86400000 ? 'soon' : undefined;
}

export function StockPage({ data, identity, refresh, focus }: BatchProps & { focus: string | null }) {
  const { w, arabic } = useWorkerText();
  const name = useWorkerNames();
  const packs = data.lots
    .filter((l) => l.type === 'packaging' && (l.available ?? 0) > 0 && !gone.includes(l.state))
    // Oldest first: the jars to use first are at the top.
    .sort(
      (a, b) =>
        (a.expires_at ?? '9999').localeCompare(b.expires_at ?? '9999') || a.observed_at.localeCompare(b.observed_at),
    );
  const jars = packs.reduce((sum, l) => sum + (l.available ?? 0), 0);
  const kg = Math.round(packs.reduce((sum, l) => sum + (l.available ?? 0) * sizeOf(l), 0) * 100) / 100;
  const out = [...(data.movements ?? [])]
    .filter((m) => Number(m.quantity) < 0 && data.lots.some((l) => l.id === m.lot_id && l.type === 'packaging'))
    .sort((a, b) => String(b.observed_at).localeCompare(String(a.observed_at)))
    .slice(0, 8);
  return (
    <main className="w-main w-narrow b-stock">
      <h1>{w('stockTab')}</h1>
      <dl className="b-totals b-stock-totals">
        <div>
          <dt>
            <PackageOpen size={18} aria-hidden="true" />
            {w('jarsInStock')}
          </dt>
          <dd>{jars}</dd>
        </div>
        <div>
          <dt>
            <Scale size={18} aria-hidden="true" />
            {w('kgInStock')}
          </dt>
          <dd>{kg}</dd>
        </div>
      </dl>
      {packs.length ? (
        packs.map((lot) => (
          <StockCard key={lot.id} data={data} identity={identity} refresh={refresh} lot={lot} open={focus === lot.id} />
        ))
      ) : (
        <section className="w-card w-empty">
          <PackageOpen size={34} />
          <h2>{w('noStock')}</h2>
          <p>{w('noStockNote')}</p>
        </section>
      )}
      <MaterialsStock data={data} identity={identity} refresh={refresh} />
      {out.length > 0 && (
        <section className="w-section">
          <h2>{w('recentOut')}</h2>
          <ul className="b-card b-inputs b-out-list">
            {out.map((m) => {
              const lot = data.lots.find((l) => l.id === m.lot_id)!;
              const batch = batchOf(data, lot);
              const why = reasons.includes(m.type as Reason)
                ? w(`out_${m.type}` as WorkerWord)
                : String(m.reason ?? m.type);
              return (
                <li key={String(m.id)}>
                  <span>
                    {w('wentOut')
                      .replace('{{count}}', String(-Number(m.quantity)))
                      .replace('{{why}}', why)}
                    <small>
                      {[batch ? name(batch) : name(lot), typeof m.destination === 'string' ? m.destination : '']
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  </span>
                  <b>{dateText(String(m.observed_at), arabic, true)}</b>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </main>
  );
}

function StockCard({ data, identity, refresh, lot, open }: BatchProps & { lot: Lot; open: boolean }) {
  const { w, arabic } = useWorkerText();
  const name = useWorkerNames();
  const navigate = useNavigate();
  const [why, setWhy] = useState<Reason | null>(null);
  const [note, setNote] = useState('');
  const card = useRef<HTMLElement>(null);
  // Opened from a link to these jars: bring the card into view once.
  useEffect(() => {
    if (open) card.current?.scrollIntoView({ block: 'center' });
  }, [open]);
  const batch = batchOf(data, lot);
  const released = lot.state === 'released';
  const when = expiry(lot);
  const left = lot.available ?? 0;
  const total = Math.max(Number(lot.initial_quantity ?? left), left);
  // Jars waiting for review or past their date can only be written off, never handed out.
  const allowed = reasons.filter((r) => (released && when !== 'expired') || r === 'damaged');
  const status =
    when === 'expired'
      ? { tone: 'bad' as const, Icon: AlertTriangle, text: w('expiredShort') }
      : !released
        ? { tone: 'warn' as const, Icon: Clock, text: w('waitingReview') }
        : when === 'soon'
          ? { tone: 'warn' as const, Icon: CalendarClock, text: w('expiresSoon') }
          : { tone: 'ok' as const, Icon: Check, text: w('inStock') };
  const bestBefore = typeof lot.facts.best_before === 'string' ? `${lot.facts.best_before}T12:00:00Z` : undefined;
  const remaining = left > 0 && lot.expires_at ? timeLeftText(lot.expires_at, w) : '';
  return (
    <section
      className={`b-card ${when === 'expired' ? 'b-card-problem' : ''}`}
      aria-labelledby={`stock-${lot.id}`}
      ref={card}
    >
      <header className="b-stock-head">
        <div>
          <h3 id={`stock-${lot.id}`}>{batch ? name(batch) : name(lot)}</h3>
          <p className="b-meta">
            {w('packedOn').replace('{{date}}', dateText(lot.observed_at, arabic))} · {sizeOf(lot)}{' '}
            {unitText('kg', arabic, '')} ·{' '}
            <bdi dir="ltr" className="b-code">
              {jarCode(lot)}
            </bdi>
          </p>
        </div>
        <StatusChip status={status} />
      </header>
      <p className="b-stock-big" aria-label={`${left} ${w('ofTotal').replace('{{total}}', String(total))}`}>
        <span key={left} className="b-bump" style={{ display: 'inline-block' }}>
          {left}
        </span>
        <small> / {total}</small>
      </p>
      {total <= 24 ? (
        <ul className="b-jars" aria-hidden="true">
          {Array.from({ length: total }, (_, i) => (
            <li key={i} className={`b-jar ${i >= left ? 'b-jar-out' : !released ? 'b-jar-wait' : ''}`} />
          ))}
        </ul>
      ) : (
        <div className={`b-fill ${!released ? 'b-fill-wait' : ''}`} aria-hidden="true">
          <i style={{ width: `${total ? (left / total) * 100 : 0}%` }} />
        </div>
      )}
      {bestBefore && (
        <p className="b-life">
          <span>{w('bestBeforeShort').replace('{{date}}', dateText(bestBefore, arabic))}</span>
          {remaining && <b>{remaining}</b>}
        </p>
      )}
      <button className="w-text b-sticker-link" onClick={() => void navigate(`/stickers/${lot.id}`)}>
        <QrCode size={18} aria-hidden="true" />
        {w('stickers')}
      </button>
      {!released && ['awaiting_review', 'hold'].includes(lot.state) && (
        <button className="w-secondary" onClick={() => void navigate(`/review/${lot.id}`)}>
          {w('reviewPack')}
        </button>
      )}
      {note && (
        <p className="b-saved-note" role="status">
          {note}
        </p>
      )}
      {left > 0 && (
        <fieldset className={`b-reasons ${allowed.length === 1 ? 'b-reasons-one' : ''}`}>
          <legend>{w('jarsOutTitle')}</legend>
          {allowed.map((r) => {
            const Icon = reasonIcons[r];
            return (
              <button
                key={r}
                type="button"
                aria-pressed={why === r}
                onClick={() => {
                  setNote('');
                  setWhy(why === r ? null : r);
                }}
              >
                <Icon size={22} aria-hidden="true" />
                {w(`out_${r}` as WorkerWord)}
              </button>
            );
          })}
        </fieldset>
      )}
      {why && (
        <JarsOut
          data={data}
          identity={identity}
          refresh={refresh}
          lot={lot}
          why={why}
          onDone={(count) => {
            setWhy(null);
            if (count)
              setNote(
                w('jarsChanged')
                  .replace('{{count}}', String(count))
                  .replace('{{left}}', String(Math.max(0, left - count))),
              );
          }}
        />
      )}
    </section>
  );
}

function timeLeftText(iso: string, w: (key: WorkerWord) => string, now = Date.now()) {
  const days = Math.floor((Date.parse(iso) - now) / 86400000);
  if (days < 0) return '';
  if (days < 60) return w('daysLeft').replace('{{days}}', String(days));
  return w('monthsLeft').replace('{{months}}', String(Math.floor(days / 30)));
}

function JarsOut({
  data,
  identity,
  refresh,
  lot,
  why,
  onDone,
}: BatchProps & { lot: Lot; why: Reason; onDone: (count?: number) => void }) {
  const { w } = useWorkerText();
  const left = lot.available ?? 0;
  const [count, setCount] = useState<number | undefined>(1);
  // Where sold or given jars went (a shop, a customer, a market), when someone wants to note it.
  const [destination, setDestination] = useState('');
  const outward = why === 'sold' || why === 'given';
  const { busy, error, run } = useRun();
  const valid = count !== undefined && Number.isInteger(count) && count > 0 && count <= left;
  const set = (value: number) => setCount(Math.min(left, Math.max(1, value)));
  async function save() {
    const ok = await run(async () =>
      refresh(
        await saveAction(identity, lotConfig(data, lot), 'movement', {
          lot_id: lot.id,
          type: why,
          quantity: -count!,
          unit: 'unit',
          reason: w(`out_${why}` as WorkerWord),
          ...(outward && destination.trim() ? { destination: destination.trim() } : {}),
        }),
      ),
    );
    if (ok) onDone(count);
  }
  return (
    <div className="b-form">
      <div>
        <label className="b-stepper-label" htmlFor={`jars-${lot.id}`}>
          {w('outCount').replace('{{why}}', w(`out_${why}` as WorkerWord))}
        </label>
        <div className="b-stepper">
          <button
            type="button"
            aria-label={w('oneLess')}
            disabled={!count || count <= 1}
            onClick={() => set((count ?? 1) - 1)}
          >
            <Minus size={24} />
          </button>
          <input
            id={`jars-${lot.id}`}
            aria-label={w('howManyJars')}
            inputMode="numeric"
            value={count ?? ''}
            aria-invalid={count !== undefined && !valid}
            onChange={(e) => {
              const digits = e.target.value.replace(/\D/g, '');
              setCount(digits ? Number(digits) : undefined);
            }}
          />
          <button
            type="button"
            aria-label={w('oneMore')}
            disabled={(count ?? 0) >= left}
            onClick={() => set((count ?? 0) + 1)}
          >
            <Plus size={24} />
          </button>
        </div>
        {left > 1 && (
          <button type="button" className="b-all" onClick={() => setCount(left)}>
            {w('allJars').replace('{{count}}', String(left))}
          </button>
        )}
      </div>
      {outward && (
        <label className="w-field">
          {w('outDestination')}
          <input
            value={destination}
            onChange={(e) => setDestination(e.target.value)}
            maxLength={120}
            autoComplete="off"
            dir="auto"
          />
        </label>
      )}
      {error && (
        <p className="w-error" role="alert">
          {error}
        </p>
      )}
      <div className="b-buttons">
        <button className="w-primary" disabled={busy || !valid} onClick={() => void save()}>
          {w('saveJarsOut')}
        </button>
        <button className="w-secondary" disabled={busy} onClick={() => onDone()}>
          {w('cancel')}
        </button>
      </div>
    </div>
  );
}

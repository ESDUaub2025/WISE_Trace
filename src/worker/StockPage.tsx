// Stock (docs/BATCH_STAGES_SPEC.md 4.9): jars left per batch with their best-before, and "Jars out" with how many and
// where they went. No prices and no customers: sales and distribution come later (project lead, D5).
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Check, Clock, PackageOpen } from 'lucide-react';
import { saveAction, type Snapshot } from '../lib/data';
import type { Lot } from '../lib/domain';
import { lotConfig } from '../lib/schedules';
import { NumberInput } from '../simple/ui';
import { useNames } from '../simple/context';
import { useWorkerText, type WorkerWord } from './copy';
import { dateText } from './model';
import { useRun, type BatchProps } from './batch/CheckCard';
import './batch/batch.css';

const reasons = ['sold', 'given', 'used', 'damaged'] as const;
type Reason = (typeof reasons)[number];
const gone = ['rejected', 'closed', 'recalled', 'withdrawn'];
const soonDays = 30;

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
  const name = useNames();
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
          <dt>{w('jarsInStock')}</dt>
          <dd>{jars}</dd>
        </div>
        <div>
          <dt>kg</dt>
          <dd>{kg}</dd>
        </div>
      </dl>
      {packs.length ? (
        packs.map((lot) => (
          <StockCard
            key={lot.id}
            data={data}
            identity={identity}
            refresh={refresh}
            lot={lot}
            open={focus === lot.id}
          />
        ))
      ) : (
        <section className="w-card w-empty">
          <PackageOpen size={34} />
          <h2>{w('noStock')}</h2>
          <p>{w('noStockNote')}</p>
        </section>
      )}
      {out.length > 0 && (
        <section className="w-section">
          <h2>{w('recentOut')}</h2>
          <ul className="b-card b-inputs b-out-list">
            {out.map((m) => {
              const lot = data.lots.find((l) => l.id === m.lot_id)!;
              const batch = batchOf(data, lot);
              const why = reasons.includes(m.type as Reason) ? w(`out_${m.type}` as WorkerWord) : String(m.reason ?? m.type);
              return (
                <li key={String(m.id)}>
                  <span>
                    {w('wentOut').replace('{{count}}', String(-Number(m.quantity))).replace('{{why}}', why)}
                    <small>{batch ? name(batch) : name(lot)}</small>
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
  const name = useNames();
  const navigate = useNavigate();
  const [showing, setShowing] = useState(open);
  const batch = batchOf(data, lot);
  const released = lot.state === 'released';
  const when = expiry(lot);
  return (
    <section className={`b-card ${when === 'expired' ? 'b-card-problem' : ''}`} aria-labelledby={`stock-${lot.id}`}>
      <header className="b-card-head">
        <h3 id={`stock-${lot.id}`}>{batch ? name(batch) : name(lot)}</h3>
        {when === 'expired' ? (
          <span className="b-badge b-badge-problem">
            <AlertTriangle size={16} />
            {w('expiredShort')}
          </span>
        ) : !released ? (
          <span className="b-badge">
            <Clock size={16} />
            {w('waitingReview')}
          </span>
        ) : when === 'soon' ? (
          <span className="b-badge b-badge-warn">
            <Clock size={16} />
            {w('expiresSoon')}
          </span>
        ) : (
          <span className="b-badge b-badge-ok">
            <Check size={16} />
            {w('inStock')}
          </span>
        )}
      </header>
      <p className="b-stock-count">
        <strong>{lot.available}</strong>
        <span>
          {w('ofTotal').replace('{{total}}', String(lot.initial_quantity ?? lot.available))} · {sizeOf(lot)} kg
        </span>
      </p>
      <p className="b-meta">
        {w('packedOn').replace('{{date}}', dateText(lot.observed_at, arabic))}
        {typeof lot.facts.best_before === 'string' &&
          ` · ${w('bestBeforeShort').replace('{{date}}', dateText(`${lot.facts.best_before}T12:00:00Z`, arabic))}`}
      </p>
      {!released && ['awaiting_review', 'hold'].includes(lot.state) && (
        <button className="w-secondary" onClick={() => void navigate(`/review/${lot.id}`)}>
          {w('reviewPack')}
        </button>
      )}
      {showing ? (
        <JarsOut
          data={data}
          identity={identity}
          refresh={refresh}
          lot={lot}
          toPeople={released && when !== 'expired'}
          onDone={() => setShowing(false)}
        />
      ) : (
        <button className="w-secondary" onClick={() => setShowing(true)}>
          {w('jarsOut')}
        </button>
      )}
    </section>
  );
}

function JarsOut({
  data,
  identity,
  refresh,
  lot,
  toPeople,
  onDone,
}: BatchProps & { lot: Lot; toPeople: boolean; onDone: () => void }) {
  const { w } = useWorkerText();
  const [why, setWhy] = useState<Reason | null>(toPeople ? null : 'damaged');
  const [count, setCount] = useState<number | undefined>();
  const { busy, error, run } = useRun();
  const left = lot.available ?? 0;
  const valid = count !== undefined && Number.isInteger(count) && count > 0 && count <= left;
  async function save() {
    const ok = await run(async () =>
      refresh(
        await saveAction(identity, lotConfig(data, lot), 'movement', {
          lot_id: lot.id,
          type: why,
          quantity: -count!,
          unit: 'unit',
          reason: w(`out_${why}` as WorkerWord),
        }),
      ),
    );
    if (ok) onDone();
  }
  return (
    <div className="b-form">
      <fieldset className="b-fix">
        <legend>{w('whyOut')}</legend>
        <div className="b-chips">
          {/* Jars waiting for review or past their date can only be written off, never handed out. */}
          {reasons
            .filter((r) => toPeople || r === 'damaged')
            .map((r) => (
              <button key={r} type="button" aria-pressed={why === r} onClick={() => setWhy(r)}>
                {w(`out_${r}` as WorkerWord)}
              </button>
            ))}
        </div>
      </fieldset>
      <NumberInput
        label={w('howManyJars')}
        value={count}
        onChange={setCount}
        autoFocus={false}
        warn={count !== undefined && count > left}
        suggestion={left}
        suggestionLabel={w('allJars').replace('{{count}}', String(left))}
      />
      {error && (
        <p className="w-error" role="alert">
          {error}
        </p>
      )}
      <div className="b-buttons">
        <button className="w-primary" disabled={busy || !why || !valid} onClick={() => void save()}>
          {w('saveJarsOut')}
        </button>
        <button className="w-secondary" disabled={busy} onClick={onDone}>
          {w('cancel')}
        </button>
      </div>
    </div>
  );
}

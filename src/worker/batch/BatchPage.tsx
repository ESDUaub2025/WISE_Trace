// The batch screen (docs/BATCH_STAGES_SPEC.md): one page per stage of making kishk, with the whole process
// beside it (a sidebar on wide screens, a step bar on phones). Every input of a stage is on its page.
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, ArrowRight, Check, Plus, QrCode } from 'lucide-react';
import { saveAction, type Snapshot } from '../../lib/data';
import type { Lot } from '../../lib/domain';
import { lotConfig, stageProgress } from '../../lib/schedules';
import { fileTesting } from '../../testing/file-mode';
import {
  allocationPayload,
  batchPayload,
  batchYield,
  bestBefore,
  checkpointPayload,
  packagingPayload,
  usableWhey,
} from '../../simple/payloads';
import { answerSources, rememberedPacking, resolveQuestions, startingAnswers } from '../../simple/memory';
import { NumberInput, QuestionInput, useAnswers } from '../../simple/ui';
import { useSimple } from '../../simple/context';
import { useText } from '../../simple/text';
import { useWorkerText } from '../copy';
import { dateText, unitText } from '../model';
import { CheckCard, useRun, type BatchProps } from './CheckCard';
import {
  batchPhases,
  batchTotals,
  finishCheck,
  openProblems,
  phaseCheckpoints,
  phaseOf,
  phaseSummaries,
  recipeAmount,
  stageMovesToFinish,
  type Phase,
} from './phases';
import { nextBatchNumber, phaseIcon, useWorkerNames } from '../status';
import {
  inStock,
  itemName,
  kindOf,
  labelsForJars,
  materialName,
  materialStock,
  nameInLanguage,
} from '../../lib/materials';
import { materialIcon } from '../materialIcons';
import './batch.css';

const NEW = 'new';

export function BatchPage({
  data,
  identity,
  refresh,
  lotId,
  phaseKey,
}: BatchProps & { lotId: string; phaseKey?: string }) {
  const { w, arabic } = useWorkerText();
  const name = useWorkerNames();
  const navigate = useNavigate();
  const lot = lotId === NEW ? undefined : data.lots.find((l) => l.id === lotId && l.type === 'batch');
  const config = lotConfig(data, lot);
  const phases = batchPhases(config);
  const current = lot ? phaseOf(phases, lot.stage) : 0;
  const summaries = lot
    ? phaseSummaries(data, lot)
    : phases.map((phase, index) => ({ phase, status: index ? 'later' : 'current', problems: 0 }) as const);
  const shownIndex = Math.max(
    0,
    phases.findIndex((p) => p.key === phaseKey),
  );
  const shown = phaseKey && phases.some((p) => p.key === phaseKey) ? shownIndex : current;
  const phase = phases[shown];
  const open = (key: string) => void navigate(`/batch/${lot?.id ?? NEW}/${key}`, { replace: true });
  const label = (p: Phase) => (arabic ? p.label.ar : p.label.en);
  const stopped = !!lot?.facts.abandoned;
  const totals = lot ? batchTotals(data, lot) : undefined;
  const summary = summaries[shown];

  let panel;
  if (stopped) panel = <p className="w-notice">{w('stopped')}</p>;
  else if (!lot) panel = <NewBatch data={data} identity={identity} refresh={refresh} />;
  else if (shown > current || summary?.status === 'later')
    panel = <Later config={config} phase={phase} before={phases[shown - 1]} />;
  else if (shown === phases.length - 1)
    panel = <PackPanel data={data} identity={identity} refresh={refresh} lot={lot} phase={phase} />;
  else
    panel = (
      <StagePanel
        data={data}
        identity={identity}
        refresh={refresh}
        lot={lot}
        phase={phase}
        done={shown < current}
        first={shown === 0}
        next={phases[shown + 1]}
      />
    );

  return (
    <main className="w-main b-page">
      <button className="w-back" onClick={() => void navigate('/today')}>
        <ArrowLeft className="s-flip" size={20} />
        {w('today')}
      </button>
      <h1>{lot ? name(lot) : w('newBatch')}</h1>
      <div className="b-layout">
        <aside className="b-side">
          <nav aria-label={w('stagesNav')}>
            <ol className="b-steps">
              {summaries.map((s, index) => (
                <li key={s.phase.key} className={`b-step b-step-${s.status}`}>
                  <button
                    aria-current={index === shown ? 'step' : undefined}
                    onClick={() => open(s.phase.key)}
                    disabled={!lot && index > 0}
                  >
                    <span className="b-step-mark" aria-hidden="true">
                      {s.status === 'done' ? <Check size={18} /> : <StepIcon phase={s.phase} index={index} />}
                    </span>
                    <span className="b-step-text">
                      <span className="b-step-name">{label(s.phase)}</span>
                      {'day' in s && s.day !== undefined && s.days ? (
                        <small>
                          {w('dayOf2').replace('{{day}}', String(s.day)).replace('{{days}}', String(s.days))}
                        </small>
                      ) : null}
                    </span>
                    {s.problems > 0 && (
                      <span className="b-step-problem" aria-label={w('needsFixing')}>
                        <AlertTriangle size={16} />
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
          {totals && (
            <dl className="b-totals">
              <div>
                <dt>{w('wheyIn')}</dt>
                <dd>
                  {totals.wheyKg} {unitText('kg', arabic, '')}
                </dd>
              </div>
              {totals.ingredients.map((i) => (
                <div key={i.name}>
                  <dt>{nameInLanguage(i.name, arabic)}</dt>
                  <dd>
                    {i.kg} {unitText('kg', arabic, '')}
                  </dd>
                </div>
              ))}
              {totals.jars > 0 && (
                <div>
                  <dt>{w('jarsPacked')}</dt>
                  <dd>
                    {totals.jars} · {totals.packedKg} {unitText('kg', arabic, '')}
                  </dd>
                </div>
              )}
            </dl>
          )}
        </aside>
        <section className="b-body" aria-labelledby="b-phase-title">
          <header className="b-phase-head">
            <h2 id="b-phase-title">{label(phase)}</h2>
            {summary && 'day' in summary && summary.day !== undefined && summary.days ? (
              <DayBar day={summary.day} days={summary.days} />
            ) : null}
          </header>
          {panel}
        </section>
      </div>
    </main>
  );
}

function DayBar({ day, days }: { day: number; days: number }) {
  const { w } = useWorkerText();
  return (
    <div className="b-daybar">
      <span>{w('dayOf2').replace('{{day}}', String(day)).replace('{{days}}', String(days))}</span>
      <span className="b-daybar-track" aria-hidden="true">
        <span style={{ inlineSize: `${Math.min(100, (day / days) * 100)}%` }} />
      </span>
    </div>
  );
}

/** A page not reached yet: what will be recorded there, so the whole process can be seen ahead. */
function Later({ config, phase, before }: { config: ReturnType<typeof lotConfig>; phase: Phase; before?: Phase }) {
  const { w, arabic } = useWorkerText();
  const checks = phaseCheckpoints(config, phase);
  return (
    <div className="b-later">
      {before && (
        <p className="b-meta">{w('comesAfter').replace('{{phase}}', arabic ? before.label.ar : before.label.en)}</p>
      )}
      <h3>{w('willRecord')}</h3>
      <ul className="b-preview">
        {checks.map((c) => (
          <li key={c.key}>{arabic ? c.label.ar : c.label.en}</li>
        ))}
        {!checks.length && <li>{w('nothingHere')}</li>}
      </ul>
    </div>
  );
}

/** What went into the batch, with a way to add more while it is under way. */
function Inputs({ data, lot, canAdd }: { data: Snapshot; lot: Lot; canAdd: boolean }) {
  const { w, arabic } = useWorkerText();
  const navigate = useNavigate();
  const name = useWorkerNames();
  const edges = data.edges.filter((e) => e.output_lot_id === lot.id);
  const inputs = edges
    .map((edge) => ({ edge, input: data.lots.find((l) => l.id === edge.input_lot_id) }))
    .filter((x) => x.input && ['whey', 'ingredient'].includes(x.input.type));
  const hasIngredient = inputs.some((x) => x.input!.type === 'ingredient');
  return (
    <section className="b-card">
      <header className="b-card-head">
        <h3>{w('ingredientsTitle')}</h3>
      </header>
      <ul className="b-inputs">
        {inputs.map(({ edge, input }) => (
          <li key={`${edge.input_lot_id}`}>
            <span>{input!.type === 'whey' ? name(input) : materialName(input!, arabic)}</span>
            <b>
              {Number(edge.quantity ?? 0)} {unitText(edge.unit ?? 'kg', arabic, String(edge.unit))}
            </b>
          </li>
        ))}
      </ul>
      {!hasIngredient && <p className="w-notice">{w('noIngredientsYet')}</p>}
      {canAdd && (
        <button className="w-secondary" onClick={() => void navigate(`/task/add/${lot.id}`)}>
          <Plus size={20} />
          {w('addInput')}
        </button>
      )}
    </section>
  );
}

function StagePanel({
  data,
  identity,
  refresh,
  lot,
  phase,
  done,
  first,
  next,
}: BatchProps & { lot: Lot; phase: Phase; done: boolean; first: boolean; next?: Phase }) {
  const { arabic } = useWorkerText();
  const config = lotConfig(data, lot);
  const stage = config.definition.stages.find((s) => s.key === lot.stage);
  return (
    <>
      {!done && stage?.instructions && (
        <p className="b-instructions">{arabic ? stage.instructions.ar : stage.instructions.en}</p>
      )}
      {phaseCheckpoints(config, phase).map((c) => (
        <CheckCard key={c.key} data={data} lot={lot} checkpoint={c} identity={identity} refresh={refresh} />
      ))}
      {first && <Inputs data={data} lot={lot} canAdd={!done} />}
      {!first && !done && <Inputs data={data} lot={lot} canAdd />}
      {!done && next && <FinishBar data={data} identity={identity} refresh={refresh} lot={lot} next={next} />}
    </>
  );
}

/** The page's main button: records the stage moves that finish this page. Only a critical problem stops it (D3). */
function FinishBar({
  data,
  identity,
  refresh,
  lot,
  next,
  label,
}: BatchProps & { lot: Lot; next?: Phase; label?: string }) {
  const { w, arabic } = useWorkerText();
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useRun();
  const config = lotConfig(data, lot);
  const moves = stageMovesToFinish(config, lot);
  const { blocking, warnings } = finishCheck(data, lot);
  const progress = stageProgress(data, lot);
  const names = (list: typeof blocking) =>
    list.map((s) => (arabic ? s.checkpoint.label.ar : s.checkpoint.label.en)).join(', ');
  const needsConfirm = warnings.length > 0 || progress.early;
  if (!moves.length) return null;
  async function finish() {
    const ok = await run(async () => {
      for (const stage of moves)
        await refresh(await saveAction(identity, config, 'stage', { lot_id: lot.id, next_stage: stage }));
    });
    if (ok && next) void navigate(`/batch/${lot.id}/${next.key}`, { replace: true });
    setConfirming(false);
  }
  const text = label ?? w('moveTo').replace('{{phase}}', next ? (arabic ? next.label.ar : next.label.en) : '');
  return (
    <div className="b-finish">
      {blocking.length > 0 && (
        <p className="w-notice">
          <AlertTriangle size={20} />
          {w('fixFirst').replace('{{names}}', names(blocking))}
        </p>
      )}
      {confirming && (
        <div className="w-notice" role="alert">
          <div>
            {warnings.length > 0 && <p>{w('notRecordedList').replace('{{names}}', names(warnings))}</p>}
            {progress.early && progress.days && <p>{w('usualDays').replace('{{days}}', String(progress.days))}</p>}
          </div>
        </div>
      )}
      {error && (
        <p className="w-error" role="alert">
          {error}
        </p>
      )}
      <button
        // Ending a multi-day step before its usual days is possible but never the obvious next tap.
        className={progress.early && !confirming ? 'w-secondary' : 'w-primary'}
        disabled={busy || blocking.length > 0}
        onClick={() => (needsConfirm && !confirming ? setConfirming(true) : void finish())}
      >
        {confirming ? w('moveAnyway') : text}
        <ArrowRight className="s-flip" size={20} />
      </button>
    </div>
  );
}

/** Starting a batch: hygiene, whey (at least one delivery, D1) and ingredients, saved together. */
function NewBatch({ data, identity, refresh }: BatchProps) {
  const { w, arabic } = useWorkerText();
  const { t, amount: amountText } = useText();
  const name = useWorkerNames();
  const navigate = useNavigate();
  const config = data.config;
  const now = useMemo(() => new Date(), []);
  const whey = usableWhey(data, now);
  // The usual ingredients are always listed; one not in stock is recorded from here in two taps.
  const ingredients = useMemo(
    () => materialStock(data.lots, config).filter((s) => s.item.kind === 'ingredient'),
    [data, config],
  );
  const hygiene = config.definition.checkpoints.find((c) => c.stage === config.definition.stages[0]?.key);
  const items = hygiene?.checklist_items ?? [];
  const [answers, set, setAll] = useAnswers({}, 'batch-new');
  // The ticks are kept with the rest of this unfinished batch, so leaving the page, a reload or a locked phone does
  // not clear them. They go once the batch is saved, so each batch starts its hygiene check afresh.
  const ticks: Record<string, boolean> = Object.fromEntries(
    items.map((i) => [i.key, answers[`hygiene:${i.key}`] === 1]),
  );
  const tick = (key: string, on: boolean) => set(`hygiene:${key}`, on ? 1 : undefined);
  const { busy, error, run } = useRun();
  const wheyKg = whey.reduce((sum, l) => sum + (Number(answers[`whey:${l.id}`]) || 0), 0);
  const overWhey = whey.some((l) => (Number(answers[`whey:${l.id}`]) || 0) > (l.available ?? 0));
  const ticked = items.filter((i) => ticks[i.key]).length;
  const overIngredient = ingredients.some((s) => (Number(answers[`ingredient:${s.item.key}`]) || 0) > s.available);
  const back = encodeURIComponent('/batch/new');

  async function start() {
    const ok = await run(async () => {
      const allocations: { lot: Lot; quantity: number }[] = whey
        .filter((l) => Number(answers[`whey:${l.id}`]) > 0)
        .map((l) => ({ lot: l, quantity: Number(answers[`whey:${l.id}`]) }));
      if (!allocations.length) throw new Error('noWhey');
      for (const { item, lots } of ingredients) {
        let remaining = Number(answers[`ingredient:${item.key}`] ?? 0);
        for (const l of lots.filter(inStock)) {
          if (remaining <= 0) break;
          const take = Math.min(remaining, l.available ?? 0);
          allocations.push({ lot: l, quantity: take });
          remaining -= take;
        }
        if (remaining > 1e-9) throw new Error('over_allocation');
      }
      const parts = allocations.map((a) => allocationPayload(a.lot, '', a.quantity));
      const base = batchPayload();
      const id = await saveAction(identity, config, 'batch', {
        ...base,
        // The batch's number is saved with it, so it never changes when other phones' batches arrive.
        facts: { ...base.facts, number: nextBatchNumber(data) },
        ...(fileTesting
          ? { allocations: parts.map(({ input_lot_id, quantity, unit }) => ({ input_lot_id, quantity, unit })) }
          : {}),
      });
      if (!fileTesting)
        for (const part of parts) await saveAction(identity, config, 'allocation', { ...part, output_lot_id: id });
      await refresh(id);
      // The hygiene check done before starting is recorded on the new batch (unticked items: not right).
      if (hygiene && ticked > 0) {
        const payload = checkpointPayload({ id } as Lot, hygiene, {
          allOk: ticked === items.length,
          checklist: Object.fromEntries(items.map((i) => [i.key, !!ticks[i.key]])),
        });
        await refresh(await saveAction(identity, config, 'checkpoint', payload));
      }
      void navigate(`/batch/${id}`, { replace: true });
    });
    return ok;
  }

  return (
    <>
      {hygiene && items.length > 0 && (
        <section className="b-card">
          <header className="b-card-head">
            <h3>
              {arabic ? hygiene.label.ar : hygiene.label.en}
              <span className="b-critical">!</span>
            </h3>
            {ticked === items.length && (
              <span className="b-badge b-badge-ok">
                <Check size={16} />
                {w('ok')}
              </span>
            )}
          </header>
          <div className="b-ticks">
            {items.map((item) => (
              <label key={item.key} className="s-toggle">
                <input
                  type="checkbox"
                  checked={ticks[item.key] ?? false}
                  onChange={(e) => tick(item.key, e.target.checked)}
                />
                <span>{arabic ? item.label.ar : item.label.en}</span>
              </label>
            ))}
          </div>
          {ticked < items.length && (
            <button
              className="w-secondary"
              onClick={() =>
                setAll((current) => ({ ...current, ...Object.fromEntries(items.map((i) => [`hygiene:${i.key}`, 1])) }))
              }
            >
              <Check size={20} />
              {w('allOkShort')}
            </button>
          )}
        </section>
      )}
      <section className="b-card">
        <header className="b-card-head">
          <h3>{w('wheyTitle')}</h3>
          {wheyKg > 0 && (
            <span className="b-badge b-badge-ok">
              {wheyKg} {unitText('kg', arabic, '')}
            </span>
          )}
        </header>
        {whey.length ? (
          <div className="b-stack">
            {whey.map((l) => (
              <NumberInput
                key={l.id}
                label={name(l)}
                unit={l.unit}
                autoFocus={false}
                value={answers[`whey:${l.id}`]}
                onChange={(v) => set(`whey:${l.id}`, v)}
                suggestion={l.available}
                suggestionLabel={`${w('useAll')}: ${amountText(l.available, l.unit)}`}
                warn={(Number(answers[`whey:${l.id}`]) || 0) > (l.available ?? 0)}
                hint={w('leftAmount').replace('{{value}}', amountText(l.available, l.unit))}
              />
            ))}
          </div>
        ) : (
          <p className="w-notice">{w('noUsableWhey')}</p>
        )}
        <button className="w-secondary" onClick={() => void navigate(`/receive?return=${back}`)}>
          <Plus size={20} />
          {w('recordDelivery')}
        </button>
      </section>
      <section className="b-card">
        <header className="b-card-head">
          <h3>{w('ingredientsTitle')}</h3>
        </header>
        <div className="b-stack">
          {ingredients.map(({ item, available }) => {
            const label = itemName(item, arabic);
            if (available <= 0) {
              const Icon = materialIcon(item);
              return (
                <div key={item.key} className="b-missing">
                  <span className={`m-item-icon m-${item.kind}`} aria-hidden="true">
                    <Icon size={20} />
                  </span>
                  <span>
                    <b>{label}</b>
                    <small>{w('noneInStock')}</small>
                  </span>
                  <button
                    className="w-secondary"
                    onClick={() =>
                      void navigate(`/prepare?section=materials&kind=ingredient&item=${item.key}&return=${back}`)
                    }
                  >
                    <Plus size={18} />
                    {w('recordItem').replace('{{item}}', label)}
                  </button>
                </div>
              );
            }
            const suggested = recipeAmount(config, item.name.en, wheyKg);
            const unit = unitText(item.unit, arabic, '');
            return (
              <NumberInput
                key={item.key}
                label={label}
                unit={item.unit}
                autoFocus={false}
                value={answers[`ingredient:${item.key}`]}
                onChange={(v) => set(`ingredient:${item.key}`, v)}
                suggestion={suggested}
                suggestionLabel={
                  suggested !== undefined ? w('recipeAmount').replace('{{value}}', `${suggested} ${unit}`) : undefined
                }
                warn={(Number(answers[`ingredient:${item.key}`]) || 0) > available}
                hint={w('leftAmount').replace('{{value}}', amountText(available, item.unit))}
              />
            );
          })}
        </div>
        <button
          className="w-text b-other"
          onClick={() => void navigate(`/prepare?section=materials&kind=ingredient&item=other&return=${back}`)}
        >
          <Plus size={18} />
          {w('somethingElse')}
        </button>
      </section>
      <div className="b-finish">
        {error && (
          <p className="w-error" role="alert">
            {error}
          </p>
        )}
        <button
          className="w-primary"
          disabled={busy || wheyKg <= 0 || overWhey || overIngredient}
          onClick={() => void start()}
        >
          {w('startBatch')}
          <ArrowRight className="s-flip" size={20} />
        </button>
        {wheyKg <= 0 && whey.length > 0 && <p className="b-meta">{t('howMuchWhey')}</p>}
      </div>
    </>
  );
}

/** Grinding, then packing in one or more sessions, all on the last page. */
function PackPanel({ data, identity, refresh, lot, phase }: BatchProps & { lot: Lot; phase: Phase }) {
  const { w, arabic } = useWorkerText();
  const navigate = useNavigate();
  const config = lotConfig(data, lot);
  const last = config.definition.stages.at(-1)?.key;
  const stage = config.definition.stages.find((s) => s.key === lot.stage);
  const sessions = data.packaging.filter((p) => p.batch_id === lot.id);
  const packs = data.lots.filter((l) => l.type === 'packaging' && sessions.some((p) => p.lot_id === l.id));
  // Packing can take several sessions: a batch whose first jars are already in stock (released) can still pack more.
  const canPack = lot.stage === last && ['draft', 'in_production', 'awaiting_review', 'released'].includes(lot.state);
  return (
    <>
      {stage?.instructions && lot.stage !== last && (
        <p className="b-instructions">{arabic ? stage.instructions.ar : stage.instructions.en}</p>
      )}
      {phaseCheckpoints(config, phase).map((c) => (
        <CheckCard key={c.key} data={data} lot={lot} checkpoint={c} identity={identity} refresh={refresh} />
      ))}
      {lot.stage !== last && (
        <FinishBar data={data} identity={identity} refresh={refresh} lot={lot} label={w('groundDone')} />
      )}
      {canPack && <PackForm data={data} identity={identity} refresh={refresh} lot={lot} />}
      {packs.length > 0 && (
        <section className="b-card">
          <header className="b-card-head">
            <h3>{w('packedSessions')}</h3>
          </header>
          <ul className="b-inputs">
            {packs.map((pack) => (
              <li key={pack.id}>
                <span>
                  {pack.initial_quantity} × {String(pack.facts.size_kg)} {unitText('kg', arabic, '')} ·{' '}
                  {dateText(pack.observed_at, arabic)}
                </span>
                {['awaiting_review', 'hold'].includes(pack.state) ? (
                  <button className="w-text" onClick={() => void navigate(`/review/${pack.id}`)}>
                    {w('reviewPack')}
                  </button>
                ) : (
                  <b>{w(pack.state === 'released' ? 'inStock' : pack.state === 'rejected' ? 'rejected' : 'record')}</b>
                )}
                {pack.state !== 'rejected' && (
                  <button className="w-text b-sticker-link" onClick={() => void navigate(`/stickers/${pack.id}`)}>
                    <QrCode size={18} aria-hidden="true" />
                    {w('stickers')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function PackForm({ data, identity, refresh, lot }: BatchProps & { lot: Lot }) {
  const { w, arabic } = useWorkerText();
  const { t, words } = useText();
  const navigate = useNavigate();
  const { settings } = useSimple();
  const config = lotConfig(data, lot);
  const questions = settings.questions.pack;
  const resolved = useMemo(() => resolveQuestions(questions, rememberedPacking(data)), [questions, data]);
  const [answers, set, setAll] = useAnswers(startingAnswers(resolved), `pack:${lot.id}`);
  const [reason, setReason] = useState('');
  const { busy, error, run } = useRun();
  const count = Number(answers.package_count);
  const boxes = data.lots
    .filter(
      (l) =>
        // Only what kishk is packed in (jars, bags): labels and other supplies are counted on the Stock page.
        l.type === 'packaging_material' && kindOf(l) === 'container' && inStock(l),
    )
    .sort((a, b) => a.observed_at.localeCompare(b.observed_at));
  const box = boxes.find((l) => (l.available ?? 0) >= (count || 1));
  // Every jar takes one shared label; the QR sticker printed for it tells the batches apart (lead, Dec 2026).
  const jars = count > 0 && Number.isInteger(count) ? count : 0;
  const labels = labelsForJars(data.lots, jars, config);
  const LabelIcon = materialIcon(labels.stock.item);
  // With no labels at all, say so before anyone types how many jars.
  const shortOfLabels = !labels.parts || labels.stock.available <= 0;
  const packedKg = count > 0 ? count * Number(answers.size_kg) : 0;
  const output = packedKg > 0 ? batchYield(data, config, lot.id, packedKg) : null;
  const type = String(answers.package_type ?? '');
  if (!boxes.length)
    return (
      <section className="b-card">
        <p className="w-notice">{w('noJarsMaterial')}</p>
        <button
          className="w-secondary"
          onClick={() => void navigate(`/prepare?section=materials&return=${encodeURIComponent(`/batch/${lot.id}`)}`)}
        >
          <Plus size={20} />
          {w('addMaterial')}
        </button>
      </section>
    );
  async function pack() {
    const ok = await run(async () => {
      const payload = packagingPayload({
        answers,
        batch: lot,
        material: box,
        config,
        now: new Date(),
        reason: output?.outside ? reason : '',
        labels: labels.parts,
      });
      const id = await saveAction(identity, config, 'packaging', {
        ...payload,
        answer_sources: answerSources(resolved, answers),
      });
      const after = await refresh(id);
      // Jars from a batch with no open problems and a normal yield go straight into stock (spec, Phase 2).
      // Otherwise they wait for someone to review them.
      if (!output?.outside && openProblems(after, lot.id).length === 0)
        await refresh(
          await saveAction(identity, config, 'testing_review', {
            lot_id: id,
            outcome: 'released',
            reason: w('autoReleaseReason'),
            automatic: true,
            test_only: true,
          }),
        );
    });
    if (ok) {
      setAll({ ...answers, package_count: undefined });
      setReason('');
    }
  }
  return (
    <section className="b-card">
      <header className="b-card-head">
        <h3>{w('packTitle')}</h3>
      </header>
      <div className="b-stack">
        {questions.map((q) => (
          <div key={q.key} className="b-question">
            {q.input === 'choice' && <span className="s-field-label">{words(q.label)}</span>}
            <QuestionInput question={q} value={answers[q.key]} onChange={(v) => set(q.key, v)} compact />
          </div>
        ))}
      </div>
      {count > 0 && !box && <p className="w-error">{t('noPackagingMaterial', { ns: ['simple', 'translation'] })}</p>}
      <div className={shortOfLabels ? 'b-missing' : 'b-labels'}>
        <span className={`m-item-icon m-${labels.stock.item.kind}`} aria-hidden="true">
          <LabelIcon size={20} />
        </span>
        <span>
          <b>{itemName(labels.stock.item, arabic)}</b>
          <small>
            {jars > 0
              ? w(labels.parts ? 'labelsTaken' : 'labelsShort', {
                  count: jars,
                  left: labels.stock.available - (labels.parts ? jars : 0),
                  have: labels.stock.available,
                })
              : w('labelsPerJar', { have: labels.stock.available })}
          </small>
        </span>
        {shortOfLabels && (
          <button
            className="w-secondary"
            onClick={() =>
              void navigate(`/prepare?section=materials&item=labels&return=${encodeURIComponent(`/batch/${lot.id}`)}`)
            }
          >
            <Plus size={18} />
            {w('recordItem', { item: itemName(labels.stock.item, arabic) })}
          </button>
        )}
      </div>
      {type && (
        <p className="b-meta">
          {t('bestBefore', { date: dateText(`${bestBefore(config, type, new Date())}T12:00:00Z`, arabic) })}
        </p>
      )}
      {output?.outside && output.expected && (
        <>
          <p className="w-notice">
            {output.inputKg > 0
              ? t('yieldNote', {
                  packed: Math.round(output.packedKg * 10) / 10,
                  input: Math.round(output.inputKg * 10) / 10,
                  min: Math.round(output.inputKg * output.expected.min * 10) / 10,
                  max: Math.round(output.inputKg * output.expected.max * 10) / 10,
                })
              : t('yieldNoInput')}
          </p>
          <label className="w-field">
            {t('yieldReason')}
            <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          </label>
        </>
      )}
      {error && (
        <p className="w-error" role="alert">
          {error}
        </p>
      )}
      <button
        className="w-primary"
        disabled={
          busy ||
          !(count > 0) ||
          !Number.isInteger(count) ||
          !box ||
          shortOfLabels ||
          (!!output?.outside && reason.trim().length < 5)
        }
        onClick={() => void pack()}
      >
        {w('packSave')}
        {count > 0 ? ` ${count}` : ''}
      </button>
    </section>
  );
}

/** The picture of a stage in the step bar: mixing, fermenting, drying, packing. */
function StepIcon({ phase, index }: { phase: Phase; index: number }) {
  const Icon = phaseIcon(phase, index);
  return <Icon size={18} />;
}

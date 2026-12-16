// Receiving whey on one page (docs/BATCH_STAGES_SPEC.md 4.1). Whey within every limit is ready to use at once
// (project lead, D2); whey outside the limits asks one question: use it anyway, with a reason, or don't use it.
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, ArrowRight, Check, Plus } from 'lucide-react';
import { saveAction } from '../lib/data';
import type { Lot, ReceptionMeasurement, Supplier } from '../lib/domain';
import { lotConfig } from '../lib/schedules';
import { measurementUnit } from '../lib/receipts';
import { answerSources, numberProblem, rememberedReceipt, resolveQuestions, startingAnswers } from '../simple/memory';
import { receiptPayload, rememberedEquipment, suggestDecision } from '../simple/payloads';
import { Problem, isQuick } from '../simple/flow';
import { Reading, implausible, wheySuppliers } from '../simple/receive';
import { Choices, NumberInput, QuestionInput, UsualList, useAnswers } from '../simple/ui';
import { useSimple } from '../simple/context';
import { canReceiveWhey } from '../simple/access';
import { useText } from '../simple/text';
import { useWorkerText } from './copy';
import { WorkSummary } from './WorkDetail';
import { useRun, type BatchProps } from './batch/CheckCard';
import { useWorkerNames } from './status';
import './batch/batch.css';

/** Only internal batch pages may be returned to (never a URL from the query string). */
const safeReturn = (value: string | null) => (value && /^\/batch\/[\w-]+$/.test(value) ? value : undefined);

export function ReceivePage({ data, identity, refresh, returnTo }: BatchProps & { returnTo: string | null }) {
  const { w } = useWorkerText();
  const { t } = useText();
  const navigate = useNavigate();
  const suppliers = wheySuppliers(data.suppliers);
  const last = [...data.lots]
    .filter((l) => l.type === 'whey')
    .sort((a, b) => b.observed_at.localeCompare(a.observed_at))[0]?.supplier_id;
  const [supplierId, setSupplierId] = useState(
    suppliers.find((s) => s.id === last)?.id ?? (suppliers.length === 1 ? suppliers[0].id : ''),
  );
  const [savedId, setSavedId] = useState<string | null>(null);
  const supplier = suppliers.find((s) => s.id === supplierId);
  const back = safeReturn(returnTo);
  if (!canReceiveWhey(identity))
    return (
      <main className="w-main w-narrow b-receive">
        <h1>{w('receive')}</h1>
        <p className="w-notice">{t('notReceiver')}</p>
      </main>
    );
  const here = encodeURIComponent(`/receive${back ? `?return=${encodeURIComponent(back)}` : ''}`);
  const saved = savedId ? data.lots.find((l) => l.id === savedId) : undefined;
  if (saved) return <WheyOutcome data={data} identity={identity} refresh={refresh} lot={saved} returnTo={back} />;
  return (
    <main className="w-main w-narrow b-receive">
      <button className="w-back" onClick={() => void navigate(back ?? '/today')}>
        <ArrowLeft className="s-flip" size={20} />
        {w('back')}
      </button>
      <h1>{w('receive')}</h1>
      <section className="b-card">
        <header className="b-card-head">
          <h3>{w('supplier')}</h3>
        </header>
        {suppliers.length > 0 && (
          <Choices
            label={w('supplier')}
            value={supplierId || undefined}
            onChange={setSupplierId}
            options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
          />
        )}
        <button className="w-secondary" onClick={() => void navigate(`/prepare?section=supplier&return=${here}`)}>
          <Plus size={20} />
          {w('addSupplier')}
        </button>
      </section>
      {supplier && (
        <ReceiveForm
          key={supplier.id}
          data={data}
          identity={identity}
          refresh={refresh}
          supplier={supplier}
          onSaved={setSavedId}
        />
      )}
    </main>
  );
}

function ReceiveForm({
  data,
  identity,
  refresh,
  supplier,
  onSaved,
}: BatchProps & { supplier: Supplier; onSaved: (id: string) => void }) {
  const { w } = useWorkerText();
  const { t, words } = useText();
  const { settings } = useSimple();
  const questions = settings.questions.receive;
  const rules = data.config.definition.reception_measurements ?? [];
  const resolved = useMemo(
    () => resolveQuestions(questions, rememberedReceipt(data, supplier, questions)),
    [questions, data, supplier],
  );
  // Amount and age are asked fresh every time: the last amount is a one-tap suggestion, never filled in silently.
  const fresh = ['quantity', 'hours_since_made'];
  // This supplier's last amount, offered as a one-tap suggestion.
  const remembered = useMemo(
    () =>
      data.lots
        .filter((l) => l.type === 'whey' && l.supplier_id === supplier.id)
        .sort((a, b) => b.observed_at.localeCompare(a.observed_at))[0]?.initial_quantity,
    [data.lots, supplier.id],
  );
  const [answers, set] = useAnswers({ ...startingAnswers(resolved), quantity: undefined }, supplier.id);
  const [editing, setEditing] = useState(false);
  const { busy, error, run } = useRun();
  const quantity = questions.find((q) => q.key === 'quantity');
  const made = questions.find((q) => q.key === 'hours_since_made');
  const asked = resolved.ask.filter((q) => !fresh.includes(q.key));
  const quick = asked.filter(isQuick);
  const other = asked.filter((q) => !isQuick(q));
  const usual = resolved.usual.map((u) => u.question).filter((q) => !fresh.includes(q.key));
  const readingLabel = (rule: ReceptionMeasurement) =>
    rule.key === 'ph'
      ? 'pH'
      : t(rule.key === 'reception_temperature' ? 'temperature' : rule.key, { ns: 'translation' });
  const questionReady = [...questions.filter((q) => fresh.includes(q.key)), ...asked, ...usual].every(
    (q) =>
      (!q.required || (answers[q.key] !== undefined && answers[q.key] !== '')) && !numberProblem(q, answers[q.key]),
  );
  const readingsReady = rules.every(
    (rule) =>
      answers[rule.key] === 'not_measured' ||
      ((!rule.required || Number.isFinite(answers[rule.key])) && !implausible(rule, answers[rule.key])),
  );
  const ready = Number(answers.quantity) > 0 && questionReady && readingsReady;

  async function save() {
    await run(async () => {
      const equipment = { ...rememberedEquipment(data.lots) };
      for (const rule of rules)
        if (rule.equipment_required && !equipment[rule.key]) {
          const meter = data.equipment.find((e) => e.status === 'active');
          if (meter) equipment[rule.key] = String(meter.id);
        }
      const payload = receiptPayload({
        answers,
        supplier,
        rules,
        identity,
        now: new Date(),
        equipment,
        sources: answerSources(resolved, answers),
      });
      const id = await saveAction(identity, data.config, 'receipt', payload);
      const after = await refresh(id);
      const lot = after.lots.find((l) => l.id === id);
      // Within every limit: ready to use without anyone deciding (D2). The record says it was automatic.
      if (lot) {
        const config = lotConfig(after, lot);
        const suggestion = suggestDecision(
          lot,
          config.definition.reception_measurements ?? [],
          config.definition.whey_max_age_hours,
        );
        if (suggestion.outcome === 'accepted')
          await refresh(
            await saveAction(identity, config, 'testing_review', {
              lot_id: id,
              outcome: 'accepted',
              reason: w('autoAcceptReason'),
              automatic: true,
              test_only: true,
            }),
          );
      }
      onSaved(id);
    });
  }

  return (
    <>
      <section className="b-card">
        <div className="b-stack">
          {quantity && (
            <NumberInput
              label={words(quantity.label)}
              unit={String(answers.unit ?? 'kg')}
              value={answers.quantity}
              onChange={(v) => set('quantity', v)}
              autoFocus={false}
              suggestion={typeof remembered === 'number' ? remembered : undefined}
            />
          )}
          {quantity && <Problem code={numberProblem(quantity, answers.quantity)} />}
          {made && (
            <div className="b-question">
              <span className="s-field-label">{words(made.label)}</span>
              <QuestionInput question={made} value={answers[made.key]} onChange={(v) => set(made.key, v)} compact />
            </div>
          )}
        </div>
      </section>
      {rules.length > 0 && (
        <section className="b-card">
          <header className="b-card-head">
            <h3>{w('readingsTitle')}</h3>
          </header>
          <div className="b-stack">
            {rules.map((rule) => (
              <Reading
                key={rule.key}
                rule={rule}
                label={readingLabel(rule)}
                value={answers[rule.key]}
                onChange={(v) => set(rule.key, v)}
                onNotMeasured={(off) => set(rule.key, off ? 'not_measured' : undefined)}
                autoFocus={false}
              />
            ))}
          </div>
        </section>
      )}
      {quick.length > 0 && (
        <section className="b-card">
          <header className="b-card-head">
            <h3>{w('checksTitle')}</h3>
          </header>
          <div className="b-stack">
            {quick.map((q) => (
              <div key={q.key} className="b-question">
                <span className="s-field-label">{words(q.label)}</span>
                <QuestionInput question={q} value={answers[q.key]} onChange={(v) => set(q.key, v)} compact />
              </div>
            ))}
          </div>
        </section>
      )}
      {(usual.length > 0 || other.length > 0) && (
        <section className="b-card">
          <header className="b-card-head">
            <h3>{w('deliveryDetails2')}</h3>
            {usual.length > 0 && !editing && (
              <button className="w-text" onClick={() => setEditing(true)}>
                {w('change')}
              </button>
            )}
          </header>
          {usual.length > 0 && !editing && (
            <>
              <p className="b-meta">{w('sameAsLast')}</p>
              <UsualList items={usual} answers={answers} />
            </>
          )}
          <div className="b-stack">
            {[...(editing ? usual : []), ...other].map((q) => (
              <div key={q.key} className="b-question">
                {q.input === 'choice' && <span className="s-field-label">{words(q.label)}</span>}
                <QuestionInput question={q} value={answers[q.key]} onChange={(v) => set(q.key, v)} compact />
              </div>
            ))}
          </div>
        </section>
      )}
      <div className="b-finish">
        {error && (
          <p className="w-error" role="alert">
            {error}
          </p>
        )}
        <button className="w-primary" disabled={busy || !ready} onClick={() => void save()}>
          {w('saveDelivery')}
          <ArrowRight className="s-flip" size={20} />
        </button>
      </div>
    </>
  );
}

/** What happened to a delivery: ready to use, not used, or the one question for whey outside the limits. */
export function WheyOutcome({ data, identity, refresh, lot, returnTo }: BatchProps & { lot: Lot; returnTo?: string }) {
  const { w } = useWorkerText();
  const { t } = useText();
  const name = useWorkerNames();
  const navigate = useNavigate();
  const config = lotConfig(data, lot);
  const suggestion = suggestDecision(
    lot,
    config.definition.reception_measurements ?? [],
    config.definition.whey_max_age_hours,
  );
  const [choice, setChoice] = useState<'accepted' | 'rejected' | ''>('');
  const [reason, setReason] = useState('');
  const { busy, error, run } = useRun();
  const undecided = ['received', 'hold'].includes(lot.state);
  const issueText = (issue: (typeof suggestion.issues)[number]) => {
    const rule = (config.definition.reception_measurements ?? []).find(
      (r) => r.key === (issue.measurement ?? issue.key),
    );
    const label = (issue.measurement ?? issue.key) === 'ph' ? 'pH' : w('temperature');
    if (issue.key === 'not_measured') return t('issue_not_measured', { name: label });
    if (issue.value === undefined) return t('issue_' + issue.key);
    // "pH 7.5 (safe range 4–6)", "Temperature 14 °C (safe range 0–10 °C)": the unit only where it is not the name.
    const unit = rule && measurementUnit(rule) !== label ? measurementUnit(rule) : '';
    return `${label} ${issue.value}${unit ? ' ' + unit : ''} (${t('safeRange', { min: issue.min ?? '', max: issue.max ?? '', unit }).trim()})`;
  };
  async function decide() {
    await run(async () =>
      refresh(
        await saveAction(identity, config, 'testing_review', {
          lot_id: lot.id,
          outcome: choice,
          reason: reason.trim() || w(choice === 'rejected' ? 'notUsedReason' : 'autoAcceptReason'),
          test_only: true,
        }),
      ),
    );
  }
  const next = () => void navigate(returnTo ?? '/batch/new');
  return (
    <main className="w-main w-narrow b-receive" data-saved>
      <button className="w-back" onClick={() => void navigate('/today')}>
        <ArrowLeft className="s-flip" size={20} />
        {w('today')}
      </button>
      <h1>{name(lot)}</h1>
      {lot.state === 'accepted' && (
        <section className="b-outcome b-outcome-ok" role="status">
          <Check size={32} />
          <div>
            <h2>{w('readyToUse')}</h2>
            <p>{w('withinLimits')}</p>
          </div>
        </section>
      )}
      {lot.state === 'rejected' && (
        <section className="b-outcome" role="status">
          <h2>{w('wheyNotUsed')}</h2>
        </section>
      )}
      {undecided && (
        <section className="b-outcome b-outcome-warn">
          <AlertTriangle size={32} />
          <div>
            <h2>{w('outsideTitle')}</h2>
            <ul>
              {suggestion.age.tooOld && (
                <li>
                  {w('tooOld')
                    .replace('{{hours}}', String(suggestion.age.hours))
                    .replace('{{max}}', String(config.definition.whey_max_age_hours))
                    .replace(/ (Put it on hold|ضعه قيد).*$/, '')}
                </li>
              )}
              {suggestion.issues.map((issue) => (
                <li key={issue.key + (issue.measurement ?? '')}>{issueText(issue)}</li>
              ))}
            </ul>
          </div>
        </section>
      )}
      {undecided && (
        <section className="b-card">
          <Choices
            label={w('decision')}
            value={choice || undefined}
            onChange={(v) => setChoice(v as 'accepted' | 'rejected')}
            options={[
              ...(suggestion.age.tooOld ? [] : [{ value: 'accepted', label: w('useAnyway') }]),
              { value: 'rejected', label: w('dontUse') },
            ]}
          />
          {choice && (
            <label className="w-field">
              {w(choice === 'accepted' ? 'whyUse' : 'whyNotUse')}
              <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} />
            </label>
          )}
          {error && (
            <p className="w-error" role="alert">
              {error}
            </p>
          )}
          <button
            className="w-primary"
            disabled={busy || !choice || (choice === 'accepted' && reason.trim().length < 5)}
            onClick={() => void decide()}
          >
            {w('save')}
          </button>
        </section>
      )}
      {lot.state === 'accepted' && (lot.available ?? 0) > 0 && (
        <button className="w-primary" onClick={next}>
          {returnTo ? w('continue') : w('startWithIt')}
          <ArrowRight className="s-flip" size={20} />
        </button>
      )}
      <button className="w-secondary" onClick={() => void navigate('/today')}>
        {w('today')}
      </button>
      <details className="w-disclosure">
        <summary>{w('deliveryDetails')}</summary>
        <WorkSummary data={data} lot={lot} checks />
      </details>
    </main>
  );
}

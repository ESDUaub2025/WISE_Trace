import { useMemo, useState } from 'react';
import { saveAction } from '../lib/data';
import { lotConfig } from '../lib/schedules';
import type { Lot } from '../lib/domain';
import { answerSources, rememberedPacking, rememberedSale, resolveQuestions, startingAnswers } from './memory';
import {
  batchYield,
  bestBefore,
  packableBatches,
  packagingPayload,
  salePayload,
  sellableLots,
  isSale,
  lossPayload,
} from './payloads';
import { guardScreen, Runner, useQuestionScreens, type PipelineProps, type Screen } from './flow';
import { Choices, Done, Step, useAnswers } from './ui';
import type { Question } from './settings';
import { useNames } from './context';
import { useText } from './text';
import { formatDay } from '../lib/format';
import i18n from '../i18n';
import { fileTesting } from '../testing/file-mode';
import { useWorkerText } from '../worker/copy';

const round = (value: number) => Math.round(value * 100) / 100;

function lotScreen(
  id: string,
  title: string,
  lots: Lot[],
  value: string | undefined,
  choose: (id: string) => void,
  detail: (lot: Lot) => string,
  name: (lot: Lot | undefined) => string,
  picture: string,
): Screen {
  return {
    id,
    title,
    ready: !!value,
    summary: () => name(lots.find((l) => l.id === value)),
    body: (next) => (
      <Choices
        label={title}
        value={value}
        onChange={(v) => {
          choose(v);
          if (!fileTesting) setTimeout(next, 180);
        }}
        options={lots.map((l) => ({ value: l.id, label: name(l), detail: detail(l) || undefined, picture }))}
      />
    ),
  };
}

export function Pack(props: PipelineProps) {
  const { t } = useText();
  const { w } = useWorkerText();
  const name = useNames();
  const batches = packableBatches(props.data);
  const [batchId, setBatchId] = useState(batches.find((l) => l.id === props.lotId)?.id ?? batches[0]?.id);
  const questions = props.settings.questions.pack;
  const resolved = useMemo(() => resolveQuestions(questions, rememberedPacking(props.data)), [questions, props.data]);
  const [answers, set] = useAnswers(startingAnswers(resolved));
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [saved, setSaved] = useState<{ count: number; bestBefore: string } | null>(null);
  const [yieldReason, setYieldReason] = useState('');
  const [boxId, setBoxId] = useState<string | undefined>();
  const questionScreens = useQuestionScreens({ resolved, answers, set, suggestions: rememberedPacking(props.data) });
  const batch = batches.find((l) => l.id === batchId) ?? batches.find((l) => l.id === props.lotId) ?? batches[0];
  if (saved)
    return (
      <Done
        title={t('packed', { count: saved.count })}
        message={`${t('bestBefore', { date: formatDay(saved.bestBefore, i18n.language) })}. ${t('needsRelease')}`}
        onHome={props.onCompleted ?? props.onClose}
      />
    );
  if (!batches.length)
    return (
      <Step title={t('pack')} pipeline="pack" onClose={props.onClose}>
        <p className="s-lead">{t('noBatchReady')}</p>
      </Step>
    );
  if (props.onPrepare && !props.data.lots.some((l) => l.type === 'packaging_material' && (l.available ?? 0) > 0))
    return (
      <Step
        title={t('pack')}
        pipeline="pack"
        onClose={props.onClose}
        action={{ label: w('addMaterial'), onClick: () => props.onPrepare!('materials') }}
      >
        <p className="s-lead">{w('requiredSetup')}</p>
      </Step>
    );
  const count = Number(answers.package_count);
  // Pouches come from one box (material lot) per packing. The person picks the box when several can cover the count.
  const boxes = props.data.lots
    .filter(
      (l) =>
        l.type === 'packaging_material' && !['rejected', 'closed', 'hold'].includes(l.state) && (l.available ?? 0) > 0,
    )
    .sort((a, b) => a.observed_at.localeCompare(b.observed_at));
  const fitting = count > 0 ? boxes.filter((l) => (l.available ?? 0) >= count) : boxes;
  const box = fitting.find((l) => l.id === boxId) ?? fitting[0];
  const fullest = Math.max(0, ...boxes.map((l) => l.available ?? 0));
  const total = boxes.reduce((sum, l) => sum + (l.available ?? 0), 0);
  const countScreens = guardScreen(
    questionScreens,
    'package_count',
    count > 0 && !fitting.length ? (total >= count ? 'packInParts' : 'noPackagingMaterial') : undefined,
    { count, max: fullest },
  );
  const boxScreen: Screen = {
    id: 'box',
    title: t('whichBox'),
    ready: !!box,
    summary: () => String(box?.facts.name ?? ''),
    body: () => (
      <Choices
        label={t('whichBox')}
        value={box?.id}
        onChange={setBoxId}
        options={fitting.map((l) => ({
          value: l.id,
          label: String(l.facts.name ?? w('materials')),
          detail: t('boxLeft', { count: l.available ?? 0 }),
          picture: '📦',
        }))}
      />
    ),
  };
  if (fitting.length > 1)
    countScreens.splice(countScreens.findIndex((s) => s.id === 'package_count') + 1, 0, boxScreen);
  const screens = [
    ...(batches.length > 1
      ? [lotScreen('batch', t('whichBatch'), batches, batch?.id, setBatchId, () => '', name, '🍲')]
      : []),
    ...countScreens,
  ];
  // Packed mass far from what the ingredients can give is usually a counting slip; the procedure asks for a reason.
  const packedKg = count * Number(answers.size_kg);
  const output =
    batch && packedKg > 0 ? batchYield(props.data, lotConfig(props.data, batch), batch.id, packedKg) : null;
  async function save() {
    setBusy(true);
    setError('');
    try {
      const config = lotConfig(props.data, batch);
      const payload = packagingPayload({
        answers,
        batch: batch!,
        material: box,
        config,
        now: new Date(),
        reason: output?.outside ? yieldReason : '',
      });
      const id = await saveAction(props.identity, config, 'packaging', {
        ...payload,
        answer_sources: answerSources(resolved, answers),
      });
      await props.onSaved(id);
      setSaved({ count: payload.package_count, bestBefore: payload.best_before });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'error');
    } finally {
      setBusy(false);
    }
  }
  const type = String(answers.package_type ?? '');
  const last = screens.at(-1);
  if (last && batch)
    screens[screens.length - 1] = {
      ...last,
      title: last.title,
      body: (next) => (
        <>
          {last.body(next)}
          <p className="s-meta">
            {t('bestBefore', {
              date: formatDay(bestBefore(lotConfig(props.data, batch), type, new Date()), i18n.language),
            })}
          </p>
        </>
      ),
    };
  if (output?.outside && output.expected)
    screens.push({
      id: 'yield',
      title: t('yieldTitle'),
      ready: yieldReason.trim().length >= 5,
      summary: () => yieldReason.trim(),
      body: () => (
        <>
          <p className="s-banner s-warn-banner">
            {output.inputKg > 0
              ? t('yieldNote', {
                  packed: round(output.packedKg),
                  input: round(output.inputKg),
                  min: round(output.inputKg * output.expected!.min),
                  max: round(output.inputKg * output.expected!.max),
                })
              : t('yieldNoInput')}
          </p>
          <label className="s-number">
            <span className="s-field-label">{t('yieldReason')}</span>
            <textarea rows={3} value={yieldReason} onChange={(e) => setYieldReason(e.target.value)} maxLength={500} />
          </label>
        </>
      ),
    });
  if (screens[0]) screens[0] = { ...screens[0], hint: screens[0].hint ?? 'pack' };
  return (
    <Runner
      screens={screens}
      onClose={props.onClose}
      onSave={save}
      saveLabel={t('pack')}
      busy={busy}
      error={error}
      pipeline="pack"
    />
  );
}

export function Sell(props: PipelineProps) {
  const { t } = useText();
  const name = useNames();
  const stock = sellableLots(props.data, new Date());
  const [lotId, setLotId] = useState(stock.find((l) => l.id === props.lotId)?.id ?? stock[0]?.id);
  // The screen can open before the latest records arrive (right after a release); the choice then follows the stock.
  const lot = stock.find((l) => l.id === lotId) ?? stock.find((l) => l.id === props.lotId) ?? stock[0];
  const questions = props.settings.questions.sell;
  const resolved = useMemo(() => resolveQuestions(questions, rememberedSale(props.data)), [questions, props.data]);
  const [answers, set] = useAnswers(startingAnswers(resolved));
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [saved, setSaved] = useState<{ total: number; currency: string; type: string; count: number } | null>(null);
  // The exchange rate only matters when the sale is not in dollars.
  // The price is asked after the currency and shows it, so pounds are never saved as dollars.
  const priceUnit = t(answers.currency === 'LBP' ? 'priceLBP' : 'priceUSD');
  const visible = useMemo(() => {
    const withUnit = (q: Question) => (q.key === 'unit_price' ? { ...q, unit: priceUnit } : q);
    // Only a sale asks for price, currency and buyer.
    const shown = (q: Question) =>
      (q.key !== 'usd_rate' || answers.currency !== 'USD') &&
      (isSale(answers) || !['unit_price', 'currency', 'usd_rate', 'customer_category'].includes(q.key));
    return {
      ...resolved,
      ask: resolved.ask.filter(shown).map(withUnit),
      usual: resolved.usual.filter((u) => shown(u.question)).map((u) => ({ ...u, question: withUnit(u.question) })),
    };
  }, [resolved, answers, priceUnit]);
  // "What happened to the pouches?" comes first: the usual price and buyer only matter once it is a sale.
  const kindScreens = useQuestionScreens({
    resolved: { ...visible, ask: visible.ask.filter((q) => q.key === 'transaction_type'), usual: [] },
    answers,
    set,
  });
  const restScreens = useQuestionScreens({
    resolved: {
      ...visible,
      ask: visible.ask.filter((q) => q.key !== 'transaction_type'),
      usual: visible.usual.filter((u) => u.question.key !== 'transaction_type'),
    },
    answers,
    set,
    suggestions: rememberedSale(props.data),
  });
  const questionScreens = [...kindScreens, ...restScreens];
  if (saved)
    return (
      <Done
        title={
          saved.type === 'sale'
            ? t('saleSaved', { total: saved.total, currency: saved.currency })
            : t('pouchesRecorded', { count: saved.count })
        }
        onHome={props.onCompleted ?? props.onClose}
      />
    );
  if (!stock.length)
    return (
      <Step title={t('sell')} pipeline="sell" onClose={props.onClose}>
        <p className="s-lead">{t('nothingToSell')}</p>
      </Step>
    );
  const screens = [
    ...(stock.length > 1
      ? [
          lotScreen(
            'stock',
            t('whichStock'),
            stock,
            lot?.id,
            setLotId,
            (l) => t('left', { n: l.available ?? 0 }),
            name,
            '🛍️',
          ),
        ]
      : []),
    ...guardScreen(
      questionScreens,
      'quantity',
      Number(answers.quantity) > (lot?.available ?? 0) ? 'saleExceedsStock' : undefined,
    ),
  ];
  async function save() {
    setBusy(true);
    setError('');
    try {
      const type = String(answers.transaction_type ?? 'sale');
      const config = lotConfig(props.data, lot);
      if (type === 'lost') {
        const id = await saveAction(props.identity, config, 'movement', lossPayload(answers, lot!));
        await props.onSaved(id);
        setSaved({ total: 0, currency: '', type, count: Number(answers.quantity) });
        return;
      }
      const payload = salePayload(answers, lot!);
      const id = await saveAction(props.identity, config, 'sale', payload);
      await props.onSaved(id);
      setSaved({ total: payload.total, currency: payload.currency, type, count: payload.quantity });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'error');
    } finally {
      setBusy(false);
    }
  }
  if (screens[0]) screens[0] = { ...screens[0], hint: screens[0].hint ?? 'sell' };
  return (
    <Runner
      screens={screens}
      onClose={props.onClose}
      onSave={save}
      saveLabel={t('sell')}
      busy={busy}
      error={error}
      pipeline="sell"
    />
  );
}

// How the worker app names things and shows where they stand: one tone, icon and word per record, used on Today,
// My work, Stock and the batch pages, so a status looks the same wherever it appears. A status is never shown by
// colour alone: the icon and the word carry it too.
import type { ComponentType } from 'react';
import {
  Ban,
  Blend,
  CircleAlert,
  CircleCheck,
  Clock,
  CookingPot,
  Hourglass,
  Package,
  PackageX,
  Sun,
  TriangleAlert,
  type LucideProps,
} from 'lucide-react';
import type { Row, Snapshot } from '../lib/data';
import type { Checkpoint, Lot } from '../lib/domain';
import { lotConfig, stageProgress } from '../lib/schedules';
import { isExpired, isMaterial, materialName } from '../lib/materials';
import { madeAt } from '../simple/names';
import { useNames, useSimple } from '../simple/context';
import { batchPhases, openProblems, phaseOf, type Phase } from './batch/phases';
import { useWorkerText, type WorkerWord } from './copy';
import { lotStatus } from './model';
export { nextBatchNumber } from './model';

export type Tone = 'bad' | 'warn' | 'go' | 'ok' | 'idle';
type Icon = ComponentType<LucideProps>;
export interface Status {
  tone: Tone;
  Icon: Icon;
  text: string;
}

const phaseIcons: Record<string, Icon> = { mix: Blend, ferment: Hourglass, dry: Sun, pack: Package };
const iconsInOrder = [Blend, Hourglass, Sun, Package];
/** The picture of a stage of making kishk: mixing bowl, hourglass while it ferments, sun for drying, a pack. */
export const phaseIcon = (phase: Phase | undefined, index: number): Icon =>
  (phase && phaseIcons[phase.key]) ?? iconsInOrder[Math.min(index, iconsInOrder.length - 1)] ?? CookingPot;

/** The batch a pack of jars was filled from. */
export function batchOfPack(data: Pick<Snapshot, 'packaging' | 'lots'>, lot: Lot) {
  const id = data.packaging.find((p) => p.lot_id === lot.id)?.batch_id;
  return data.lots.find((l) => l.id === id);
}

/**
 * Names in the worker app. A batch is "Batch 3": its number is stored when it is made, so a colleague's records
 * arriving later never renumber it. Two phones offline can pick the same number; those batches also show their time.
 * Jars are named after their batch. Everything else keeps its everyday name.
 */
export function useWorkerNames() {
  const base = useNames();
  const { data } = useSimple();
  const { w, language, arabic } = useWorkerText();
  return (lot: Lot | undefined): string => {
    if (!lot) return '';
    if (isMaterial(lot) && materialName(lot, arabic)) return materialName(lot, arabic);
    if (typeof lot.facts.name === 'string' && lot.facts.name && lot.type !== 'batch') return lot.facts.name;
    if (lot.type === 'batch' && Number(lot.facts.number) > 0) {
      const n = Number(lot.facts.number);
      const shared = data?.lots.some((l) => l.id !== lot.id && l.type === 'batch' && Number(l.facts.number) === n);
      const label = w('batchNo').replace('{{n}}', String(n));
      return shared ? `${label} · ${madeAt(lot.observed_at, language)}` : label;
    }
    if (lot.type === 'packaging' && data) {
      const batch = batchOfPack(data, lot);
      if (batch && Number(batch.facts.number) > 0)
        return w('jarsOfBatch').replace('{{batch}}', w('batchNo').replace('{{n}}', String(batch.facts.number)));
    }
    return base(lot);
  };
}

/** Problems someone can fix: failed checks and similar. A whey used despite its readings is a decision, not a task. */
export const fixableProblems = (data: Pick<Snapshot, 'deviations'>, lotId: string) =>
  openProblems(data, lotId).filter((d) => d.source !== 'override');

const number = (value: number, arabic: boolean) =>
  new Intl.NumberFormat(arabic ? 'ar-LB-u-nu-latn' : 'en-GB', { maximumFractionDigits: 2 }).format(value);

/** What is wrong, in one sentence ("Drying inspection: 60 °C, safe 10–50 °C"), and the stage page to fix it on. */
export function problemOf(data: Snapshot, lot: Lot, w: (key: WorkerWord) => string, arabic: boolean) {
  const problem = fixableProblems(data, lot.id)[0];
  if (!problem) return undefined;
  const config = lotConfig(data, lot);
  const check: Checkpoint | undefined = config.definition.checkpoints.find((c) => c.key === problem.definition_key);
  const phases = batchPhases(config);
  const phase = check ? phases[phaseOf(phases, check.stage)] : undefined;
  const label = check ? (arabic ? check.label.ar : check.label.en) : w('needsFixing');
  const record = data.records.find((r: Row) => `check:${String(r.id)}` === problem.id);
  const value = (record?.payload as Row | undefined)?.value;
  const unit = check?.unit ? ` ${check.unit}` : '';
  // In Arabic, "10–50 °C" would read back to front: isolate the numbers left to right.
  const [open, close] = arabic ? ['⁦', '⁩'] : ['', ''];
  let text = label;
  if (typeof value === 'number' && check?.min !== undefined && check.max !== undefined)
    text = w('problemRange')
      .replace('{{check}}', label)
      .replace('{{value}}', `${open}${number(value, arabic)}${unit}${close}`)
      .replace('{{min}}', `${open}${number(check.min, arabic)}`)
      .replace('{{max}}', `${number(check.max, arabic)}${unit}${close}`);
  else if (check) text = w('problemList').replace('{{check}}', label);
  return { text, phase };
}

function timeLeft(iso: string | undefined, w: (key: WorkerWord) => string, now: number) {
  if (!iso) return '';
  const hours = (Date.parse(iso) - now) / 3600000;
  if (!(hours > 0)) return '';
  if (hours < 48) return w('hoursLeft').replace('{{hours}}', String(Math.floor(hours)));
  const days = Math.floor(hours / 24);
  if (days < 60) return w('daysLeft').replace('{{days}}', String(days));
  return w('monthsLeft').replace('{{months}}', String(Math.floor(days / 30)));
}

const expired = (lot: Lot, now: number) => !!lot.expires_at && Date.parse(lot.expires_at) <= now;
const gone = ['rejected', 'closed', 'recalled', 'withdrawn'];

/** Where a record stands, as a tone, an icon and a short phrase. */
export function statusOf(
  data: Snapshot,
  lot: Lot,
  w: (key: WorkerWord) => string,
  arabic: boolean,
  now = Date.now(),
): Status {
  const plain = lotStatus(data, lot, arabic, w);
  if (lot.type === 'batch') {
    if (lot.facts.abandoned) return { tone: 'idle', Icon: Ban, text: w('stopped') };
    if (fixableProblems(data, lot.id).length) return { tone: 'bad', Icon: TriangleAlert, text: w('needsFixing') };
    if (['draft', 'in_production'].includes(lot.state)) {
      // Named by the worker's four pages (Mix, Ferment, Dry, Pack), as on Today and the batch page.
      const phases = batchPhases(lotConfig(data, lot));
      const index = phaseOf(phases, lot.stage);
      const phase = phases[index];
      const progress = stageProgress(data, lot, now);
      const name = phase ? (arabic ? phase.label.ar : phase.label.en) : plain;
      const text = progress.multiDay
        ? `${name} · ${w('dayOf2').replace('{{day}}', String(progress.day)).replace('{{days}}', String(progress.days))}`
        : name;
      return { tone: 'go', Icon: phaseIcon(phase, index), text };
    }
    if (lot.state === 'awaiting_review') return { tone: 'warn', Icon: Clock, text: w('waitingReview') };
    if (lot.state === 'released') return { tone: 'ok', Icon: CircleCheck, text: w('packedState') };
    return { tone: 'idle', Icon: CookingPot, text: plain };
  }
  if (lot.type === 'whey') {
    if (['received', 'hold'].includes(lot.state)) return { tone: 'warn', Icon: CircleAlert, text: w('received') };
    if (lot.state === 'accepted' && (lot.available ?? 0) > 0) {
      if (expired(lot, now)) return { tone: 'bad', Icon: Clock, text: w('expired') };
      const left = timeLeft(lot.expires_at, w, now);
      return { tone: 'ok', Icon: CircleCheck, text: left ? `${w('accepted')} · ${left}` : w('accepted') };
    }
    return { tone: 'idle', Icon: CircleCheck, text: plain };
  }
  if (lot.type === 'packaging') {
    const left = lot.available ?? 0;
    if (gone.includes(lot.state) || left <= 0) return { tone: 'idle', Icon: PackageX, text: plain };
    if (expired(lot, now)) return { tone: 'bad', Icon: TriangleAlert, text: w('expiredShort') };
    if (lot.state !== 'released') return { tone: 'warn', Icon: Clock, text: w('waitingReview') };
    return {
      tone: 'ok',
      Icon: CircleCheck,
      text: `${w('inStock')} · ${w('jarsUnit').replace('{{count}}', String(left))}`,
    };
  }
  if (lot.state === 'rejected') return { tone: 'bad', Icon: Ban, text: plain };
  if ((lot.available ?? 0) > 0 && isExpired(lot, now)) return { tone: 'bad', Icon: TriangleAlert, text: plain };
  return (lot.available ?? 0) > 0
    ? { tone: 'ok', Icon: CircleCheck, text: plain }
    : { tone: 'idle', Icon: Package, text: plain };
}

export function StatusChip({ status, className = '' }: { status: Status; className?: string }) {
  const { Icon } = status;
  return (
    <span className={`w-chip w-chip-${status.tone} ${className}`.trim()}>
      <Icon size={16} aria-hidden="true" />
      {status.text}
    </span>
  );
}

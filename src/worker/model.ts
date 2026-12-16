import type { Snapshot } from '../lib/data';
import type { Lot } from '../lib/domain';
import { stageProgress } from '../lib/schedules';
import { isExpired } from '../lib/materials';
import { nextForBatch, type Job } from '../simple/jobs';
import type { WorkerWord } from './copy';

/** Where a job is done: a batch's work on its stage page, a delivery's decision on its whey page. */
export const taskPath = (job: Job) => {
  if (job.pipeline === 'receive') return '/receive';
  if (job.pipeline === 'decide' && job.lotId) return `/whey/${job.lotId}`;
  if (job.pipeline === 'batch') return '/batch/new';
  if (['check', 'stage', 'add', 'pack'].includes(job.pipeline) && job.lotId) return `/batch/${job.lotId}`;
  return `/task/${job.pipeline}/${job.lotId ?? ''}${job.checkpoint ? '/' + encodeURIComponent(job.checkpoint) : ''}`;
};

export function nextJob(data: Snapshot, lot: Lot): Job | undefined {
  if (lot.sync_status === 'conflict') return undefined;
  if (lot.type === 'batch' && ['draft', 'in_production'].includes(lot.state))
    return nextForBatch(data, lot, new Date());
  if (lot.type === 'whey' && ['received', 'hold'].includes(lot.state))
    return { key: `review:${lot.id}`, pipeline: 'decide', lotId: lot.id, overdue: false };
  if (lot.type === 'whey' && needsClosing(lot))
    return { key: `close:${lot.id}`, pipeline: 'close' as Job['pipeline'], lotId: lot.id, overdue: false };
  return undefined;
}

/**
 * True when the batch's only next job is to finish a step that takes days and is not due yet
 * (day 2 of a 7-day fermentation). Such a batch is shown as in progress, never pushed as "next to do".
 */
export function waitingOnTime(data: Snapshot, lot: Lot, job: Job | undefined) {
  return job?.pipeline === 'stage' && stageProgress(data, lot).early;
}

/** Whey that can no longer be used but still shows a quantity: rejected, or past its use-by time. */
export function needsClosing(lot: Lot, now = Date.now()) {
  if (lot.type !== 'whey' || (lot.available ?? 0) <= 0) return false;
  return (
    lot.state === 'rejected' || (lot.state === 'accepted' && !!lot.expires_at && Date.parse(lot.expires_at) <= now)
  );
}

export const jobWord = (job: Job): WorkerWord =>
  ({
    receive: 'receive',
    batch: 'batch',
    check: 'check',
    stage: 'move',
    pack: 'pack',
    sell: 'sell',
    decide: 'review',
    close: 'closeTitle',
    full_app: 'view',
  })[job.pipeline as string] as WorkerWord;

export function lotStatus(data: Snapshot, lot: Lot, arabic: boolean, w: (key: WorkerWord) => string) {
  if (lot.type === 'batch' && ['draft', 'in_production'].includes(lot.state)) {
    const progress = stageProgress(data, lot);
    const stage = progress.stage;
    if (stage) {
      const label = arabic ? stage.label.ar : stage.label.en;
      return progress.multiDay
        ? `${label} · ${w('dayOf').replace('{{day}}', String(progress.day)).replace('{{days}}', String(progress.days))}`
        : label;
    }
  }
  // Materials and ingredients are decided on when they arrive: after that they are in stock, past their date or used up.
  if (['ingredient', 'packaging_material'].includes(lot.type)) {
    if (lot.state === 'rejected') return w('rejected');
    if ((lot.available ?? 0) > 0 && isExpired(lot)) return w('expired');
    return w((lot.available ?? 0) > 0 ? 'inStock' : 'usedUp');
  }
  if (lot.type === 'batch' && lot.facts.abandoned) return w('stopped');
  if (lot.type === 'whey' && lot.state !== 'closed') {
    if ((lot.available ?? 0) <= 0 && lot.state === 'accepted') return w('usedUp');
    if (lot.state === 'accepted' && lot.expires_at && Date.parse(lot.expires_at) <= Date.now()) return w('expired');
  }
  if (lot.type === 'packaging' && lot.state === 'released' && (lot.available ?? 0) <= 0) return w('soldOut');
  const states: WorkerWord[] = [
    'received',
    'accepted',
    'hold',
    'rejected',
    'draft',
    'in_production',
    'awaiting_review',
    'released',
    'closed',
  ];
  return states.includes(lot.state as WorkerWord) ? w(lot.state as WorkerWord) : w('record');
}

/** Units as people read them: "kg" is "كغ" in Arabic; counted things are pouches. */
export function unitText(unit: string | undefined, arabic: boolean, pouches: string) {
  if (unit === 'unit') return pouches;
  if (unit === 'kg') return arabic ? 'كغ' : 'kg';
  if (unit === 'L') return arabic ? 'ل' : 'L';
  return unit ?? '';
}

/** Problems on a record that nobody has resolved yet. */
export function openProblems(data: Pick<Snapshot, 'deviations'>, lotId: string) {
  return data.deviations.filter((d) => d.lot_id === lotId && !['closed', 'resolved'].includes(String(d.status)));
}

/** The name a person goes by in this workspace, for "who recorded this". */
export function personName(data: Pick<Snapshot, 'members'>, id: unknown) {
  const member = data.members.find((m) => m.id === id);
  return typeof member?.display_name === 'string' ? member.display_name : '';
}

export function dateText(value: unknown, arabic: boolean, time = false) {
  const date = new Date(String(value));
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat(arabic ? 'ar-LB-u-nu-latn' : 'en-GB', {
    timeZone: 'Asia/Beirut',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...(time ? ({ hour: '2-digit', minute: '2-digit' } as const) : {}),
  }).format(date);
}

/** Never turn arbitrary stored data into UI text. Only explicitly understood evidence is presented. */
export function evidenceText(payload: Record<string, unknown>, arabic: boolean, yes: string, no: string): string[] {
  const out: string[] = [];
  const value = payload.value ?? payload.confirmed_value;
  if (typeof value === 'number' && Number.isFinite(value))
    out.push(
      `${new Intl.NumberFormat(arabic ? 'ar-LB-u-nu-latn' : 'en-GB').format(value)} ${typeof payload.unit === 'string' ? payload.unit : ''}`.trim(),
    );
  else if (typeof value === 'boolean') out.push(value ? yes : no);
  if (typeof payload.all_ok === 'boolean') out.push(payload.all_ok ? yes : no);
  for (const key of ['note', 'reason']) if (typeof payload[key] === 'string' && payload[key]) out.push(payload[key]);
  return out;
}

/** The number the next batch gets: one more than the highest this phone knows. Saved with the batch, never recounted. */
export function nextBatchNumber(data: Pick<Snapshot, 'lots'>) {
  return (
    data.lots.reduce(
      (top, l) => (l.type === 'batch' && Number(l.facts.number) > top ? Number(l.facts.number) : top),
      0,
    ) + 1
  );
}

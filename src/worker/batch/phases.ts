// The batch screen's logic (docs/BATCH_STAGES_SPEC.md): procedure stages grouped into a few pages,
// the state of each check, what stops a page from being finished, and the batch's running totals.
// Pure functions over the snapshot, so the rules are tested without a browser.
import type { Checkpoint, Config, Lot } from '../../lib/domain';
import type { Row, Snapshot } from '../../lib/data';
import { lotConfig, stageProgress } from '../../lib/schedules';

type Words = { en: string; ar: string };
export interface Phase {
  key: string;
  label: Words;
  /** Procedure stage keys recorded on this page, in order. */
  stages: string[];
}

/** The procedure's pages. A stage without a `phase` (or a procedure without `phases`) is a page of its own. */
export function batchPhases(config: Config): Phase[] {
  const named = new Map((config.definition.phases ?? []).map((p) => [p.key, p.label]));
  const result: Phase[] = [];
  for (const stage of config.definition.stages) {
    const key = stage.phase && named.has(stage.phase) ? stage.phase : stage.key;
    const last = result.at(-1);
    if (last?.key === key) last.stages.push(stage.key);
    else result.push({ key, label: named.get(key) ?? stage.label, stages: [stage.key] });
  }
  return result;
}

export const phaseOf = (phases: Phase[], stage: string | undefined) =>
  Math.max(
    0,
    phases.findIndex((p) => p.stages.includes(stage ?? '')),
  );

export const isCritical = (checkpoint: Pick<Checkpoint, 'severity'>) => checkpoint.severity === 'critical';
const time = (row: Row) => Date.parse(String(row.observed_at));
const byTime = (a: Row, b: Row) => time(a) - time(b);

/** Problems on a batch nobody has resolved yet; `key` narrows them to one check. */
export function openProblems(data: Pick<Snapshot, 'deviations'>, lotId: string, key?: string) {
  return data.deviations.filter(
    (d) =>
      d.lot_id === lotId &&
      !['closed', 'resolved'].includes(String(d.status)) &&
      (key === undefined || d.definition_key === key),
  );
}

export interface CheckState {
  checkpoint: Checkpoint;
  /** Every record of this check on the batch, oldest first. */
  records: Row[];
  latest?: Row;
  /** The latest record passed. */
  passed: boolean;
  /** A failure of this check is still open: it needs what was done, and a passing recheck. */
  problem: boolean;
  /** When the next record of a repeating check is due (local schedule), if any. */
  dueAt?: string;
}

export function checkState(data: Snapshot, lot: Lot, checkpoint: Checkpoint): CheckState {
  const records = data.records
    .filter((r) => r.lot_id === lot.id && r.definition_key === checkpoint.key && r.sync_status !== 'conflict')
    .sort(byTime);
  const latest = records.at(-1);
  const due = data.tasks.find(
    (t) =>
      t.status === 'open' &&
      t.kind === 'checkpoint_due' &&
      t.lot_id === lot.id &&
      t.details.definition_key === checkpoint.key,
  );
  return {
    checkpoint,
    records,
    latest,
    passed: !!latest && (latest.payload as Row | undefined)?.all_ok !== false,
    problem: openProblems(data, lot.id, checkpoint.key).length > 0,
    dueAt: due?.due_at,
  };
}

export const phaseCheckpoints = (config: Config, phase: Phase) =>
  config.definition.checkpoints.filter((c) => phase.stages.includes(c.stage));

/**
 * Whether the batch's current stage can be finished (project lead, D3): only a critical check that has not passed,
 * or whose failure is still open, stops it. Other required checks that are missing or failed are warnings.
 */
export function finishCheck(data: Snapshot, lot: Lot) {
  const config = lotConfig(data, lot);
  const states = config.definition.checkpoints
    .filter((c) => c.stage === lot.stage)
    .map((c) => checkState(data, lot, c));
  return {
    blocking: states.filter((s) => isCritical(s.checkpoint) && (!s.passed || s.problem)),
    warnings: states.filter(
      (s) => !isCritical(s.checkpoint) && (s.problem || (s.checkpoint.required && !s.records.length)),
    ),
  };
}

/**
 * The stage moves that finish the batch's current page: from the current stage to the first stage of the next page.
 * The last page is finished by packing, so it has none beyond reaching its last stage.
 */
export function stageMovesToFinish(config: Config, lot: Lot) {
  const stages = config.definition.stages.map((s) => s.key);
  const phases = batchPhases(config);
  const page = phases[phaseOf(phases, lot.stage)];
  const from = stages.indexOf(lot.stage ?? '');
  if (!page || from < 0) return [];
  const lastOfPage = stages.indexOf(page.stages.at(-1)!);
  const isLastPage = page === phases.at(-1);
  const until = isLastPage ? lastOfPage : lastOfPage + 1;
  return stages.slice(from + 1, until + 1);
}

export type PhaseStatus = 'done' | 'current' | 'later';
export interface PhaseSummary {
  phase: Phase;
  status: PhaseStatus;
  /** Open problems on this page's checks. */
  problems: number;
  /** "Day 3 of about 7" for the current page when its stage takes days. */
  day?: number;
  days?: number;
}

/** True once some of the batch has been packed. */
export const isPacked = (data: Pick<Snapshot, 'packaging'>, lot: Lot) =>
  data.packaging.some((p) => p.batch_id === lot.id);

export function phaseSummaries(data: Snapshot, lot: Lot, now = Date.now()): PhaseSummary[] {
  const config = lotConfig(data, lot);
  const phases = batchPhases(config);
  const current = phaseOf(phases, lot.stage);
  const packed = isPacked(data, lot) && !['draft', 'in_production'].includes(lot.state);
  const progress = stageProgress(data, lot, now);
  return phases.map((phase, index) => {
    const status: PhaseStatus =
      index < current || (packed && index === phases.length - 1) ? 'done' : index === current ? 'current' : 'later';
    const keys = new Set(phaseCheckpoints(config, phase).map((c) => c.key));
    const problems = openProblems(data, lot.id).filter((d) => keys.has(String(d.definition_key))).length;
    return {
      phase,
      status,
      problems,
      ...(status === 'current' && progress.multiDay ? { day: progress.day, days: progress.days } : {}),
    };
  });
}

const normal = (value: string) => value.trim().toLocaleLowerCase();
/** kg of an ingredient the recipe suggests for this much whey, matched by name in either language. */
export function recipeAmount(config: Config, ingredient: string, wheyKg: number) {
  const item = config.definition.recipe?.ingredients.find((i) =>
    [i.name.en, i.name.ar].some((name) => normal(name) === normal(ingredient)),
  );
  if (!item || !(wheyKg > 0)) return undefined;
  return Math.round(item.per_kg_whey * wheyKg * 100) / 100;
}

/** What went into the batch and what came out, for the batch header. */
export function batchTotals(data: Snapshot, lot: Lot) {
  let wheyKg = 0;
  const ingredients = new Map<string, number>();
  for (const edge of data.edges.filter((e) => e.output_lot_id === lot.id)) {
    const input = data.lots.find((l) => l.id === edge.input_lot_id);
    if (input?.type === 'whey') wheyKg += Number(edge.quantity ?? 0);
    if (input?.type === 'ingredient') {
      const name = String(input.facts.ingredient_type ?? input.facts.name ?? '');
      ingredients.set(name, (ingredients.get(name) ?? 0) + Number(edge.quantity ?? 0));
    }
  }
  const packs = data.packaging.filter((p) => p.batch_id === lot.id);
  return {
    wheyKg: round(wheyKg),
    ingredients: [...ingredients].map(([name, kg]) => ({ name, kg: round(kg) })),
    jars: packs.reduce((sum, p) => sum + Number(p.package_count ?? 0), 0),
    packedKg: round(packs.reduce((sum, p) => sum + Number(p.mass_kg ?? 0), 0)),
  };
}
const round = (value: number) => Math.round(value * 100) / 100;

/** The day in Lebanon a moment falls on ("2026-12-16"): daily jobs count by the local day, not the last 24 hours. */
export const localDay = (value: string | number | Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Beirut' }).format(new Date(value));

/** Daily jobs (Dec 2026): knead once a day while fermenting, take the drying temperature once a day while drying. */
export const dailyChecks: Record<string, string> = { fermentation: 'kneading', drying: 'drying_temperature' };

/** Whether a check was recorded today. */
export const doneToday = (state: CheckState, now = Date.now()) =>
  state.records.some((r) => localDay(String(r.observed_at)) === localDay(now));

/** The daily jobs not done yet today, one per batch under way that is fermenting or drying. */
export function dueToday(data: Snapshot, now = Date.now()) {
  const due: { lot: Lot; checkpoint: Checkpoint; phase: Phase }[] = [];
  for (const lot of data.lots) {
    if (lot.type !== 'batch' || !['draft', 'in_production'].includes(lot.state) || lot.facts.abandoned) continue;
    const key = dailyChecks[lot.stage ?? ''];
    const config = lotConfig(data, lot);
    const checkpoint = config.definition.checkpoints.find((c) => c.key === key && c.stage === lot.stage);
    if (!checkpoint || doneToday(checkState(data, lot, checkpoint), now)) continue;
    const phases = batchPhases(config);
    due.push({ lot, checkpoint, phase: phases[phaseOf(phases, lot.stage)] });
  }
  return due.sort((a, b) => a.lot.observed_at.localeCompare(b.lot.observed_at));
}

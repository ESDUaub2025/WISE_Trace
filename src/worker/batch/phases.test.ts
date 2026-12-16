import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../../lib/data';
import type { Config, Lot } from '../../lib/domain';
import { demoConfig, ids } from '../../lib/demo';
import { emptyTestWorkspace } from '../../testing/empty-workspace';
import {
  batchPhases,
  batchTotals,
  dueToday,
  finishCheck,
  phaseSummaries,
  recipeAmount,
  stageMovesToFinish,
} from './phases';

const batch = (stage: string): Lot => ({
  id: 'batch',
  cooperative_id: ids.coop,
  type: 'batch',
  code: 'KB',
  state: 'in_production',
  unit: 'kg',
  initial_quantity: 0,
  producer_id: ids.producer,
  device_id: ids.device,
  config_version_id: ids.config,
  observed_at: '2026-12-01T08:00:00Z',
  stage,
  facts: {},
});
function workspace(lot: Lot, extra: Partial<Snapshot> = {}): Snapshot {
  return { ...emptyTestWorkspace([]), lots: [lot], ...extra };
}
const check = (key: string, ok: boolean, at = '2026-12-01T09:00:00Z') => ({
  id: `${key}-${at}`,
  lot_id: 'batch',
  definition_key: key,
  observed_at: at,
  payload: { all_ok: ok },
});

describe('batch pages', () => {
  it('groups the sample procedure into Mix, Ferment, Dry and Pack', () => {
    expect(batchPhases(demoConfig).map((p) => [p.key, p.stages])).toEqual([
      ['mix', ['preparation', 'mixing']],
      ['ferment', ['fermentation']],
      ['dry', ['drying']],
      ['pack', ['grinding', 'packing']],
    ]);
  });
  it('gives each stage its own page when the procedure names no pages', () => {
    const plain: Config = {
      ...demoConfig,
      definition: {
        ...demoConfig.definition,
        phases: undefined,
        stages: demoConfig.definition.stages.map((s) => ({ ...s, phase: undefined })),
      },
    };
    expect(batchPhases(plain)).toHaveLength(demoConfig.definition.stages.length);
  });
  it('finishes a page by moving to the first stage of the next page', () => {
    expect(stageMovesToFinish(demoConfig, batch('preparation'))).toEqual(['mixing', 'fermentation']);
    expect(stageMovesToFinish(demoConfig, batch('mixing'))).toEqual(['fermentation']);
    expect(stageMovesToFinish(demoConfig, batch('drying'))).toEqual(['grinding']);
    // The last page ends with packing, not with another stage.
    expect(stageMovesToFinish(demoConfig, batch('grinding'))).toEqual(['packing']);
    expect(stageMovesToFinish(demoConfig, batch('packing'))).toEqual([]);
  });
  it('is stopped only by a critical check that has not passed or is still a problem', () => {
    const lot = batch('preparation');
    expect(finishCheck(workspace(lot), lot).blocking.map((s) => s.checkpoint.key)).toEqual(['hygiene']);
    const fixed = workspace(lot, { records: [check('hygiene', true)] });
    expect(finishCheck(fixed, lot).blocking).toEqual([]);
    const open = workspace(lot, {
      records: [check('hygiene', true)],
      deviations: [{ id: 'd', lot_id: 'batch', definition_key: 'hygiene', status: 'open' }],
    });
    expect(finishCheck(open, lot).blocking).toHaveLength(1);
    // A missing drying check is a warning, not a stop.
    const drying = batch('drying');
    expect(finishCheck(workspace(drying), drying)).toMatchObject({ blocking: [], warnings: [{}] });
  });
  it('marks pages done, current and later, with the day of a long stage and its open problems', () => {
    const lot = batch('fermentation');
    const data = workspace(lot, {
      stageEvents: [{ lot_id: 'batch', stage: 'fermentation', observed_at: '2026-12-01T10:00:00Z' }],
      deviations: [{ id: 'd', lot_id: 'batch', definition_key: 'kneading', status: 'open' }],
    });
    const summary = phaseSummaries(data, lot, Date.parse('2026-12-03T12:00:00Z'));
    expect(summary.map((s) => s.status)).toEqual(['done', 'current', 'later', 'later']);
    expect(summary[1]).toMatchObject({ day: 3, days: 7, problems: 1 });
  });
  it('suggests ingredient amounts from the recipe, matching names in either language', () => {
    expect(recipeAmount(demoConfig, 'bulgur', 30)).toBe(9.9);
    expect(recipeAmount(demoConfig, 'ملح', 30)).toBe(0.6);
    expect(recipeAmount(demoConfig, 'Sumac', 30)).toBeUndefined();
  });
  it('adds up whey, ingredients and jars for the batch header', () => {
    const lot = batch('packing');
    const whey = { ...batch('x'), id: 'whey', type: 'whey' };
    const bulgur = { ...batch('x'), id: 'bulgur', type: 'ingredient', facts: { ingredient_type: 'Bulgur' } };
    const data = workspace(lot, {
      lots: [lot, whey, bulgur],
      edges: [
        { input_lot_id: 'whey', output_lot_id: 'batch', quantity: 30 },
        { input_lot_id: 'whey', output_lot_id: 'batch', quantity: 10 },
        { input_lot_id: 'bulgur', output_lot_id: 'batch', quantity: 13.2 },
      ],
      packaging: [{ batch_id: 'batch', package_count: 20, mass_kg: 10 }],
    });
    expect(batchTotals(data, lot)).toEqual({
      wheyKg: 40,
      ingredients: [{ name: 'Bulgur', kg: 13.2 }],
      jars: 20,
      packedKg: 10,
    });
  });
  it('lists the daily jobs still to do today: kneading while fermenting, the drying temperature while drying', () => {
    const now = Date.parse('2026-12-03T15:00:00Z');
    const fermenting = batch('fermentation');
    expect(dueToday(workspace(fermenting), now).map((d) => [d.checkpoint.key, d.phase.key])).toEqual([
      ['kneading', 'ferment'],
    ]);
    // Kneaded yesterday: due again today. Kneaded this morning (Lebanon time): done for today.
    const yesterday = { records: [check('kneading', true, '2026-12-02T09:00:00Z')] };
    expect(dueToday(workspace(fermenting, yesterday), now)).toHaveLength(1);
    const morning = { records: [check('kneading', true, '2026-12-03T05:00:00Z')] };
    expect(dueToday(workspace(fermenting, morning), now)).toHaveLength(0);
    expect(dueToday(workspace(batch('drying')), now).map((d) => d.checkpoint.key)).toEqual(['drying_temperature']);
    expect(dueToday(workspace(batch('mixing')), now)).toHaveLength(0);
    expect(dueToday(workspace({ ...fermenting, facts: { abandoned: true } }), now)).toHaveLength(0);
  });
});

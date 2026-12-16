import { describe, expect, it } from 'vitest';
import type { Envelope } from '../lib/domain';
import { demoConfig, ids } from '../lib/demo';
import { validateTestAction } from './action-validation';

const now = Date.parse('2026-11-15T10:00:00Z');
let index = 0;
const event = (action: string, payload: Record<string, unknown>, id = `event-${++index}`): Envelope => ({
  id,
  action,
  payload,
  author_id: ids.producer,
  cooperative_id: ids.coop,
  device_id: ids.device,
  config_version_id: ids.config,
  observed_at: '2026-11-15T09:00:00Z',
});
const receipt = event(
  'receipt',
  {
    type: 'whey',
    quantity: 120,
    unit: 'kg',
    generation_at: '2026-11-15T08:00:00Z',
    facts: { ph: 5.2, reception_temperature: 4 },
  },
  'whey',
);
const accepted = event('testing_review', {
  lot_id: 'whey',
  outcome: 'accepted',
  reason: 'Checked sample readings',
  test_only: true,
});
const batch = event('batch', { allocations: [{ input_lot_id: 'whey', quantity: 40, unit: 'kg' }] }, 'batch');
const material = event('receipt', { type: 'packaging_material', quantity: 100, unit: 'unit' }, 'material');
const packed = event(
  'packaging',
  { batch_id: 'batch', packaging_material_id: 'material', package_count: 10, size_kg: 0.5, best_before: '2027-01-01' },
  'packed',
);
const release = event('testing_review', {
  lot_id: 'packed',
  outcome: 'released',
  reason: 'Reviewed for testing',
  test_only: true,
});
const checks = demoConfig.definition.checkpoints
  .filter((c) => c.required)
  .map((c) => event('checkpoint', { lot_id: 'batch', definition_key: c.key, values: { all_ok: true } }));

describe('shared testing workflow consistency', () => {
  it('releases packed jars without the minor checks, but never past an open problem (lead, D3)', () => {
    const history = [receipt, accepted, batch, material, packed];
    const hygiene = checks.filter((c) => c.payload.definition_key === 'hygiene');
    expect(validateTestAction([...history, ...hygiene], release, now)).toBeUndefined();
    const problem = event('deviation', { lot_id: 'batch', description: 'Drying too hot', status: 'open' });
    expect(validateTestAction([...history, ...hygiene, problem], release, now)).toBe('reviewProblemsFirst');
  });
  it('lets jars out of stock: to people only once released and in date, damaged ones at any time', () => {
    const history = [receipt, accepted, batch, material, packed, ...checks];
    const out = (type: string, quantity: number) =>
      event('movement', { lot_id: 'packed', type, quantity: -quantity, unit: 'unit' });
    expect(validateTestAction(history, out('sold', 2), now)).toBe('notReleased');
    expect(validateTestAction(history, out('damaged', 1), now)).toBeUndefined();
    expect(validateTestAction([...history, release], out('sold', 2), now)).toBeUndefined();
    expect(validateTestAction([...history, release], out('given', 11), now)).toBe('saleExceedsStock');
    expect(validateTestAction([...history, release], out('used', 1), Date.parse('2027-02-01T10:00:00Z'))).toBe(
      'expiredStock',
    );
  });
  it('accepts an explicit in-range decision and an atomic batch with the selected amount', () => {
    expect(validateTestAction([receipt], accepted, now)).toBeUndefined();
    expect(validateTestAction([receipt, accepted], batch, now)).toBeUndefined();
  });
  it('checks the latest shared quantities when another tester has consumed stock', () => {
    const second = event('batch', { allocations: [{ input_lot_id: 'whey', quantity: 81, unit: 'kg' }] });
    expect(validateTestAction([receipt, accepted, batch], second, now)).toBe('over_allocation');
  });
  it('adds duplicate allocations before validating instead of accepting each separately', () => {
    expect(
      validateTestAction(
        [receipt, accepted],
        event('batch', {
          allocations: [
            { input_lot_id: 'whey', quantity: 80, unit: 'kg' },
            { input_lot_id: 'whey', quantity: 80, unit: 'kg' },
          ],
        }),
        now,
      ),
    ).toBe('over_allocation');
  });
  it('rejects unaccepted, expired and mismatched-unit inputs', () => {
    expect(validateTestAction([receipt], batch, now)).toBe('wheyNotAccepted');
    expect(validateTestAction([receipt, accepted], batch, now + 72 * 3600000)).toBe('wheyNotAccepted');
    expect(
      validateTestAction(
        [receipt, accepted],
        event('batch', { allocations: [{ input_lot_id: 'whey', quantity: 1, unit: 'L' }] }),
        now,
      ),
    ).toBe('allocationUnitMismatch');
  });
  it('adds nothing to a batch once it has started (Dec 2026)', () => {
    expect(
      validateTestAction(
        [receipt, accepted, batch],
        event('allocation', { input_lot_id: 'whey', output_lot_id: 'batch', quantity: 1, unit: 'kg' }),
        now,
      ),
    ).toBe('noAddingDuringProduction');
  });
  it('starts a batch only with ingredients accepted on inspection and still in date', () => {
    const bulgur = (id: string, facts: Record<string, unknown>) =>
      event('receipt', { type: 'ingredient', quantity: 20, unit: 'kg', facts: { item: 'bulgur', ...facts } }, id);
    const start = (id: string) =>
      event('batch', {
        allocations: [
          { input_lot_id: 'whey', quantity: 40, unit: 'kg' },
          { input_lot_id: id, quantity: 5, unit: 'kg' },
        ],
      });
    const history = [
      receipt,
      accepted,
      bulgur('good', { decision: 'accepted', expiry_date: '2027-06-30' }),
      bulgur('refused', { decision: 'rejected', decision_reason: 'Mould' }),
      bulgur('old', { decision: 'accepted', expiry_date: '2026-11-14' }),
      bulgur('legacy', {}),
    ];
    expect(validateTestAction(history, start('good'), now)).toBeUndefined();
    expect(validateTestAction(history, start('refused'), now)).toBe('materialNotAccepted');
    expect(validateTestAction(history, start('old'), now)).toBe('materialExpired');
    // Recorded before deliveries were inspected: still usable.
    expect(validateTestAction(history, start('legacy'), now)).toBeUndefined();
  });
  it('accepts whey outside the limits or with a missing reading only with a written justification', () => {
    const outside = [{ ...receipt, payload: { ...receipt.payload, facts: { ph: 7, reception_temperature: 4 } } }];
    const short = { ...accepted, payload: { ...accepted.payload, reason: 'fine' } };
    expect(validateTestAction(outside, short, now)).toBe('overrideReasonRequired');
    expect(validateTestAction(outside, accepted, now)).toBeUndefined();
    const missing = [{ ...receipt, payload: { ...receipt.payload, facts: { ph: 5 } } }];
    expect(validateTestAction(missing, short, now)).toBe('overrideReasonRequired');
  });
  it('never accepts whey past its age limit, whatever the reason', () => {
    expect(validateTestAction([receipt], accepted, now + 72 * 3600000)).toBe('wheyNotAccepted');
  });
  it('requires test provenance and a decision reason', () => {
    expect(
      validateTestAction([receipt], { ...accepted, payload: { ...accepted.payload, test_only: false } }, now),
    ).toBe('reasonRequired');
  });
  it('keeps packing separate from test release and prevents overselling', () => {
    const history = [receipt, accepted, batch, material, packed];
    const sale = event('sale', { packaging_lot_id: 'packed', quantity: 2 });
    expect(validateTestAction(history, sale, now)).toBe('notReleased');
    expect(validateTestAction([...history, ...checks], release, now)).toBeUndefined();
    expect(
      validateTestAction([...history, release, sale], event('sale', { packaging_lot_id: 'packed', quantity: 9 }), now),
    ).toBe('saleExceedsStock');
  });
  it('requires completed checks and resolved problems before test release', () => {
    const history = [receipt, accepted, batch, material, packed];
    expect(validateTestAction(history, release, now)).toBe('reviewChecksFirst');
    const problem = event('deviation', { lot_id: 'batch', description: 'Needs checking', status: 'open' });
    expect(validateTestAction([...history, ...checks, problem], release, now)).toBe('reviewProblemsFirst');
    expect(
      validateTestAction(
        [...history, ...checks, problem, event('testing_resolve', { lot_id: 'batch', reason: 'Checked' })],
        release,
        now,
      ),
    ).toBeUndefined();
    expect(
      validateTestAction(
        [
          ...history,
          ...checks,
          event('checkpoint', {
            lot_id: 'batch',
            definition_key: demoConfig.definition.checkpoints[0].key,
            values: { all_ok: false },
          }),
        ],
        release,
        now,
      ),
    ).toBe('reviewProblemsFirst');
  });
  it('keeps a failed check as an open problem until someone records how it was resolved', () => {
    const key = demoConfig.definition.checkpoints[0].key;
    const failed = event('checkpoint', { lot_id: 'batch', definition_key: key, values: { all_ok: false } });
    const redone = event('checkpoint', { lot_id: 'batch', definition_key: key, values: { all_ok: true } });
    const history = [receipt, accepted, batch, material, packed, ...checks, failed, redone];
    // Repeating the check with a good result does not erase that it once failed.
    expect(validateTestAction(history, release, now)).toBe('reviewProblemsFirst');
    expect(
      validateTestAction(
        [...history, event('testing_resolve', { lot_id: 'batch', reason: 'Cleaned and checked again' })],
        release,
        now,
      ),
    ).toBeUndefined();
  });
  it('names the missing check when a step is finished too early', () => {
    const move = event('stage', { lot_id: 'batch', next_stage: demoConfig.definition.stages[1].key });
    expect(validateTestAction([receipt, accepted, batch], move, now)).toBe('stageChecksFirst');
    expect(validateTestAction([receipt, accepted, batch, checks[0]], move, now)).toBeUndefined();
  });
  // Project lead, Dec 2026 (docs/BATCH_STAGES_SPEC.md D3, D4).
  const stagesUntil = (stage: string) => {
    const keys = demoConfig.definition.stages.map((s) => s.key);
    return keys.slice(1, keys.indexOf(stage) + 1).map((next_stage) => event('stage', { lot_id: 'batch', next_stage }));
  };
  const hygiene = (ok: boolean) =>
    event('checkpoint', { lot_id: 'batch', definition_key: 'hygiene', values: { all_ok: ok } });
  it('lets a step finish without a non-critical check, but never past a failed critical one', () => {
    const atDrying = [receipt, accepted, batch, hygiene(true), ...stagesUntil('drying')];
    const finishDrying = event('stage', { lot_id: 'batch', next_stage: 'grinding' });
    expect(validateTestAction(atDrying, finishDrying, now)).toBeUndefined();
    const toMixing = event('stage', { lot_id: 'batch', next_stage: 'mixing' });
    expect(validateTestAction([receipt, accepted, batch, hygiene(false)], toMixing, now)).toBe('stageChecksFirst');
    // Repeating the check alone is not enough: what was done must be recorded too.
    expect(validateTestAction([receipt, accepted, batch, hygiene(false), hygiene(true)], toMixing, now)).toBe(
      'stageChecksFirst',
    );
  });
  it('closes a check problem with the corrective action only after a passing recheck', () => {
    const fixed = event('testing_resolve', {
      lot_id: 'batch',
      definition_key: 'hygiene',
      reason: 'Cleaned the drum again',
      corrective_action: 'cleaned',
      test_only: true,
    });
    const failed = [receipt, accepted, batch, hygiene(false)];
    expect(validateTestAction(failed, fixed, now)).toBe('recheckFirst');
    const rechecked = [...failed, hygiene(true)];
    expect(validateTestAction(rechecked, fixed, now)).toBeUndefined();
    const toMixing = event('stage', { lot_id: 'batch', next_stage: 'mixing' });
    expect(validateTestAction([...rechecked, fixed], toMixing, now)).toBeUndefined();
    // Closing one check's problem leaves a problem raised by hand open.
    const raised = event('deviation', { lot_id: 'batch', description: 'Lid cracked', status: 'open' });
    const material2 = [...rechecked, raised, fixed, material, packed, ...checks];
    expect(validateTestAction(material2, release, now)).toBe('reviewProblemsFirst');
  });
  it('lets a batch be stopped with a reason before packing, and closes it to further records', () => {
    const stop = (reason: string) => event('abandon', { lot_id: 'batch', reason });
    const history = [receipt, accepted, batch];
    expect(validateTestAction(history, stop(''), now)).toBe('reasonRequired');
    expect(validateTestAction(history, stop('Mould found while drying'), now)).toBeUndefined();
    expect(validateTestAction([...history, material, packed], stop('Too late'), now)).toBe('batchAlreadyPacked');
    const stopped = [...history, stop('Mould found while drying')];
    expect(validateTestAction(stopped, checks[0], now)).toBe('batchStopped');
    expect(validateTestAction(stopped, event('stage', { lot_id: 'batch', next_stage: 'mixing' }), now)).toBe(
      'batchStopped',
    );
  });
  it('asks for a reason when the packed mass cannot come from the recorded inputs', () => {
    const lastStage = event('stage', { lot_id: 'batch', next_stage: demoConfig.definition.stages.at(-1)!.key });
    const history = [receipt, accepted, batch, material, lastStage];
    const pack = (count: number, reason = '') =>
      event('packaging', { ...packed.payload, package_count: count, size_kg: 1, reason });
    // 40 kg of whey went in; the sample procedure expects 0.1 to 2 times that.
    expect(validateTestAction(history, pack(20), now)).toBeUndefined();
    expect(validateTestAction(history, pack(90), now)).toBe('yieldReasonRequired');
    expect(validateTestAction(history, pack(90, 'Bulgur was added but not recorded'), now)).toBeUndefined();
    // Earlier packing sessions of the same batch count towards the total.
    expect(validateTestAction([...history, pack(60)], pack(30), now)).toBe('yieldReasonRequired');
  });
  it('requires the packaging material count to cover the packed units', () => {
    expect(
      validateTestAction(
        [batch, material, event('stage', { lot_id: 'batch', next_stage: demoConfig.definition.stages.at(-1)!.key })],
        event('packaging', { ...packed.payload, package_count: 101 }),
        now,
      ),
    ).toBe('noPackagingMaterial');
  });
  it('takes one shared label per jar, only from labels in stock, and counts them down', () => {
    const labels = (id: string, quantity: number) =>
      event(
        'receipt',
        { type: 'packaging_material', quantity, unit: 'unit', facts: { item: 'labels', container: false } },
        id,
      );
    const ready = [
      batch,
      material,
      labels('labels-a', 6),
      labels('labels-b', 20),
      event('stage', { lot_id: 'batch', next_stage: demoConfig.definition.stages.at(-1)!.key }),
    ];
    const pack = (parts: unknown, count = 10) =>
      event('packaging', { ...packed.payload, package_count: count, label_lots: parts });
    const both = [
      { lot_id: 'labels-a', quantity: 6 },
      { lot_id: 'labels-b', quantity: 4 },
    ];
    expect(validateTestAction(ready, pack(both), now)).toBeUndefined();
    // Every jar needs its label: fewer labels than jars, or more from a delivery than it holds, is refused.
    expect(validateTestAction(ready, pack([{ lot_id: 'labels-a', quantity: 6 }]), now)).toBe('notEnoughLabels');
    expect(validateTestAction(ready, pack([{ lot_id: 'labels-a', quantity: 10 }]), now)).toBe('notEnoughLabels');
    expect(validateTestAction(ready, pack([{ lot_id: 'nowhere', quantity: 10 }]), now)).toBe('notEnoughLabels');
    expect(validateTestAction(ready, pack([{ lot_id: 'labels-a', quantity: 'six' }]), now)).toBe('fileInvalidRecord');
    // A second packing sees the first one's labels gone.
    expect(validateTestAction([...ready, pack(both)], pack([{ lot_id: 'labels-a', quantity: 1 }], 1), now)).toBe(
      'notEnoughLabels',
    );
    expect(
      validateTestAction([...ready, pack(both)], pack([{ lot_id: 'labels-b', quantity: 16 }], 16), now),
    ).toBeUndefined();
  });
  it('finishes a delivery only once, and never for more than is left', () => {
    const finish = (quantity: number) =>
      event('material_disposition', { lot_id: 'whey', kind: 'disposed', quantity, close_lot: true });
    expect(validateTestAction([receipt, accepted, batch], finish(81), now)).toBe('over_allocation');
    expect(validateTestAction([receipt, accepted, batch], finish(80), now)).toBeUndefined();
    expect(validateTestAction([receipt, accepted, batch, finish(80)], finish(1), now)).toBe('lotClosed');
    expect(
      validateTestAction([receipt], event('material_disposition', { lot_id: 'whey', kind: 'eaten', quantity: 1 }), now),
    ).toBe('fileInvalidRecord');
  });
  it('lets released pouches be given away, used or recorded as lost, within the stock', () => {
    const history = [receipt, accepted, batch, material, packed, ...checks, release];
    const out = (transaction_type: string, quantity: number) =>
      event('sale', { packaging_lot_id: 'packed', quantity, transaction_type });
    expect(validateTestAction(history, out('donation', 2), now)).toBeUndefined();
    expect(validateTestAction(history, out('internal_use', 1), now)).toBeUndefined();
    expect(validateTestAction(history, out('barter', 1), now)).toBe('fileInvalidRecord');
    const lost = (quantity: number) => event('movement', { lot_id: 'packed', type: 'lost', quantity: -quantity });
    expect(validateTestAction(history, lost(3), now)).toBeUndefined();
    expect(validateTestAction(history, lost(11), now)).toBe('saleExceedsStock');
    expect(validateTestAction([...history, lost(10)], out('sale', 1), now)).toBe('saleExceedsStock');
  });
});

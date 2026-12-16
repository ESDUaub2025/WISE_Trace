import { describe, expect, it } from 'vitest';
import type { Lot } from './domain';
import {
  itemKeyOf,
  kindOf,
  labelLots,
  labelsForJars,
  materialCatalogue,
  materialName,
  materialReceipt,
  materialStock,
  nameInLanguage,
  runningLow,
  takeOut,
  usualMaterials,
} from './materials';

let n = 0;
const lot = (over: Partial<Lot> & { facts?: Record<string, unknown> }): Lot => ({
  id: `l${++n}`,
  cooperative_id: 'c',
  type: 'ingredient',
  code: '',
  state: 'accepted',
  unit: 'kg',
  initial_quantity: 10,
  available: 10,
  producer_id: 'p',
  device_id: 'd',
  config_version_id: 'v',
  observed_at: `2026-12-01T10:${String(n).padStart(2, '0')}:00Z`,
  facts: {},
  ...over,
});
const item = (key: string) => usualMaterials.find((i) => i.key === key)!;

describe('materials', () => {
  it('always lists the usual items, even with nothing recorded', () => {
    const keys = materialCatalogue([]).map((i) => i.key);
    expect(keys).toEqual(['bulgur', 'salt', 'jars', 'bags', 'labels']);
    expect(materialStock([]).every((s) => s.available === 0)).toBe(true);
  });

  it('matches lots typed by hand in either language to the usual item', () => {
    expect(itemKeyOf(lot({ facts: { name: 'برغل', ingredient_type: 'برغل' } }))).toBe('bulgur');
    expect(itemKeyOf(lot({ facts: { name: ' salt ' } }))).toBe('salt');
    expect(itemKeyOf(lot({ facts: { item: 'labels', name: 'whatever' } }))).toBe('labels');
  });

  it('adds anything else recorded to the list, once', () => {
    const lots = [lot({ facts: { name: 'Garlic' } }), lot({ facts: { name: 'garlic' } })];
    const extra = materialCatalogue(lots).filter((i) => !i.usual);
    expect(extra).toHaveLength(1);
    expect(extra[0]).toMatchObject({ name: { en: 'Garlic' }, kind: 'ingredient', unit: 'kg' });
  });

  it('adds recipe ingredients that are not usual items', () => {
    const config = {
      definition: {
        recipe: {
          ingredients: [
            { name: { en: 'Salt', ar: 'ملح' }, per_kg_whey: 0.02 },
            { name: { en: 'Mint', ar: 'نعنع' }, per_kg_whey: 0.01 },
          ],
        },
      },
    } as never;
    const names = materialCatalogue([], config).map((i) => i.name.en);
    expect(names.filter((x) => x === 'Salt')).toHaveLength(1);
    expect(names).toContain('Mint');
  });

  it('adds up what is in stock, leaving out used-up and closed lots', () => {
    const lots = [
      lot({ facts: { name: 'Bulgur' }, initial_quantity: 20, available: 4 }),
      lot({ facts: { item: 'bulgur', name: 'Bulgur' }, initial_quantity: 10, available: 10 }),
      lot({ facts: { name: 'Bulgur' }, available: 0 }),
      lot({ facts: { name: 'Bulgur' }, state: 'closed', available: 3 }),
    ];
    const bulgur = materialStock(lots).find((s) => s.item.key === 'bulgur')!;
    expect(bulgur.available).toBe(14);
    expect(bulgur.received).toBe(30);
    expect(bulgur.lots.map((l) => l.available)).toEqual([4, 10]);
    expect(runningLow(bulgur)).toBe(false);
    expect(runningLow({ ...bulgur, available: 5 })).toBe(true);
  });

  it('tells containers from labels; old packing material counts as a container', () => {
    expect(kindOf(lot({ type: 'packaging_material', unit: 'unit' }))).toBe('container');
    expect(kindOf(lot({ type: 'packaging_material', facts: { container: false } }))).toBe('supply');
  });

  it('records a usual item by its English name and key, so every phone names it the same', () => {
    expect(materialReceipt(item('salt'), 5)).toEqual({
      type: 'ingredient',
      quantity: 5,
      unit: 'kg',
      facts: { name: 'Salt', ingredient_type: 'Salt', item: 'salt' },
    });
    expect(materialReceipt(item('labels'), 200).facts).toMatchObject({ item: 'labels', container: false });
    expect(materialReceipt(item('jars'), 50)).toMatchObject({ type: 'packaging_material', unit: 'unit' });
    const r = materialReceipt(item('salt'), 5);
    const recorded = lot({ facts: r.facts });
    expect(materialName(recorded, true)).toBe('ملح');
    expect(nameInLanguage('Bulgur', true)).toBe('برغل');
    expect(nameInLanguage('Garlic', true)).toBe('Garlic');
  });

  it('takes out of the oldest lots first and closes the ones it empties', () => {
    const a = lot({ facts: { name: 'Labels' }, type: 'packaging_material', unit: 'unit', available: 30 });
    const b = lot({ facts: { name: 'Labels' }, type: 'packaging_material', unit: 'unit', available: 50 });
    const labels = materialStock([b, a]).find((s) => s.item.key === 'labels')!;
    expect(takeOut(labels, 40)?.map((p) => [p.lot.id, p.quantity, p.close])).toEqual([
      [a.id, 30, true],
      [b.id, 10, false],
    ]);
    expect(takeOut(labels, 81)).toBeUndefined();
    expect(takeOut(labels, 0)).toBeUndefined();
  });
  it('takes one shared label per jar from the oldest labels, and says when there are too few', () => {
    const labels = (available: number) =>
      lot({ type: 'packaging_material', unit: 'unit', available, facts: { item: 'labels', container: false } });
    const older = labels(4),
      newer = labels(30);
    const plenty = labelsForJars([newer, older], 10);
    expect(plenty.stock.available).toBe(34);
    expect(plenty.parts?.map((p) => [p.lot.id, p.quantity])).toEqual([
      [older.id, 4],
      [newer.id, 6],
    ]);
    expect(labelsForJars([older], 5).parts).toBeUndefined();
    // Nothing typed yet: nothing to take, and nothing missing.
    expect(labelsForJars([], 0).parts).toEqual([]);
  });
  it('reads the labels a packing took only when they are well formed', () => {
    expect(labelLots({})).toEqual([]);
    expect(
      labelLots({
        label_lots: [{ lot_id: 'a', quantity: 3 }, { lot_id: 'b', quantity: -1 }, { quantity: 2 }, 'x', null],
      }),
    ).toEqual([{ lot_id: 'a', quantity: 3 }]);
  });
});

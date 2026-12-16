import { describe, expect, it } from 'vitest';
import type { Lot } from './domain';
import {
  batchCost,
  deliveryAccepted,
  expiresSoon,
  isExpired,
  itemKeyOf,
  kindOf,
  receiptState,
  stockValue,
  unitPrice,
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
  it('records a delivery with its supplier, lot, expiry, price and inspection, and accepts it only when all is well', () => {
    const all = { packaging: true, clean: true, normal: true, date: true };
    const receipt = materialReceipt(item('bulgur'), 25, {
      supplierId: 's1',
      supplierLot: ' B-77 ',
      expiryDate: '2027-05-01',
      price: 30,
      currency: 'USD',
      checklist: all,
    });
    expect(receipt).toMatchObject({
      type: 'ingredient',
      supplier_id: 's1',
      facts: {
        supplier_lot: 'B-77',
        expiry_date: '2027-05-01',
        price_total: 30,
        currency: 'USD',
        decision: 'accepted',
      },
    });
    expect(receiptState(receipt)).toBe('accepted');
    const refused = materialReceipt(item('bulgur'), 25, {
      supplierId: 's1',
      checklist: { ...all, clean: false },
      reason: 'Insects in one bag',
    });
    expect(refused.facts).toMatchObject({ decision: 'rejected', decision_reason: 'Insects in one bag' });
    expect(receiptState(refused)).toBe('rejected');
    // Already past its date when it arrived: rejected, whatever was ticked.
    const late = materialReceipt(item('jars'), 100, {
      supplierId: 's1',
      checklist: { clean: true, undamaged: true, food: true },
      expired: true,
    });
    expect(late.facts).toMatchObject({ decision: 'rejected' });
    expect(deliveryAccepted('supply', { undamaged: true })).toBe(false);
    expect(receiptState({ type: 'whey', facts: { decision: 'rejected' } })).toBe('received');
  });
  it('never uses expired or rejected stock, and uses what expires soonest first', () => {
    const now = Date.parse('2026-12-16T10:00:00Z');
    const bulgur = (expiry: string | undefined, extra: Partial<Lot> = {}) =>
      lot({ facts: { item: 'bulgur', ...(expiry ? { expiry_date: expiry } : {}) }, ...extra });
    const late = bulgur('2027-09-01'),
      soon = bulgur('2027-01-05'),
      none = bulgur(undefined),
      gone = bulgur('2026-12-15'),
      refused = bulgur('2027-09-01', { state: 'rejected' });
    const stock = materialStock([late, soon, none, gone, refused], undefined, now).find(
      (s) => s.item.key === 'bulgur',
    )!;
    expect(stock.lots.map((l) => l.id)).toEqual([soon.id, late.id, none.id]);
    expect(stock.available).toBe(30);
    expect(stock.expired.map((l) => l.id)).toEqual([gone.id]);
    expect(stock.expiredAmount).toBe(10);
    expect(stock.nextExpiry).toBe('2027-01-05');
    expect(isExpired(gone, now)).toBe(true);
    // The expiry date itself is still good until the end of the day in Lebanon.
    expect(isExpired(bulgur('2026-12-16'), now)).toBe(false);
    expect(expiresSoon('2027-01-05', now)).toBe(true);
    expect(expiresSoon('2027-09-01', now)).toBe(false);
  });
  it('keeps the money: unit prices, what the stock is worth, and what went into a batch', () => {
    const bulgur = lot({
      initial_quantity: 20,
      available: 10,
      facts: { item: 'bulgur', price_total: 30, currency: 'USD' },
    });
    const salt = lot({
      initial_quantity: 5,
      available: 5,
      facts: { item: 'salt', price_total: 250000, currency: 'LBP' },
    });
    const free = lot({ initial_quantity: 4, available: 4, facts: { item: 'salt' } });
    expect(unitPrice(bulgur)).toEqual({ price: 1.5, currency: 'USD' });
    expect(unitPrice(free)).toBeUndefined();
    expect(stockValue([bulgur, salt, free])).toEqual({ USD: 15, LBP: 250000 });
    const edges = [
      { input_lot_id: bulgur.id, output_lot_id: 'b', quantity: 4 },
      { input_lot_id: salt.id, output_lot_id: 'b', quantity: 1 },
      { input_lot_id: bulgur.id, output_lot_id: 'other', quantity: 6 },
    ];
    expect(batchCost({ lots: [bulgur, salt], edges }, 'b')).toEqual({ USD: 6, LBP: 50000 });
  });
});

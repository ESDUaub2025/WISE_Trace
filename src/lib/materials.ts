// What a kishk workshop keeps in stock besides the kishk itself: ingredients, and what the kishk is packed in and
// labelled with. A short list of usual items (bulgur, salt, jars, bags, labels) is always offered, so recording them
// is one tap. Anything recorded under another name joins the list for everyone from then on.
import type { Config, Lot } from './domain';

/** An ingredient goes into the batch; a container (jar, bag) holds the packed kishk; a supply is everything else. */
export type MaterialKind = 'ingredient' | 'container' | 'supply';

export interface MaterialItem {
  key: string;
  name: { en: string; ar: string };
  kind: MaterialKind;
  unit: 'kg' | 'L' | 'unit';
  usual: boolean;
}

export const usualMaterials: MaterialItem[] = [
  { key: 'bulgur', name: { en: 'Bulgur', ar: 'برغل' }, kind: 'ingredient', unit: 'kg', usual: true },
  { key: 'salt', name: { en: 'Salt', ar: 'ملح' }, kind: 'ingredient', unit: 'kg', usual: true },
  // "Empty" keeps them apart from jars of kishk, which the Stock page also counts.
  { key: 'jars', name: { en: 'Empty jars', ar: 'عبوات فارغة' }, kind: 'container', unit: 'unit', usual: true },
  { key: 'bags', name: { en: 'Bags', ar: 'أكياس' }, kind: 'container', unit: 'unit', usual: true },
  { key: 'labels', name: { en: 'Labels', ar: 'ملصقات' }, kind: 'supply', unit: 'unit', usual: true },
];

const materialTypes = ['ingredient', 'packaging_material'];
const unusable = ['rejected', 'closed', 'hold', 'recalled', 'withdrawn'];
const normal = (value: unknown) =>
  String(value ?? '')
    .trim()
    .toLocaleLowerCase();

export const isMaterial = (lot: Lot) => materialTypes.includes(lot.type);
export const inStock = (lot: Lot) => (lot.available ?? 0) > 1e-9 && !unusable.includes(lot.state);

/** The supplier's expiry date ("2027-03-31"), when one was recorded. */
export const expiryOf = (lot: Pick<Lot, 'facts'>) =>
  typeof lot.facts.expiry_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(lot.facts.expiry_date)
    ? lot.facts.expiry_date
    : undefined;
/** Past its expiry date: the date itself is still good until the end of that day in Lebanon. */
export const isExpired = (lot: Pick<Lot, 'facts'>, now = Date.now()) => {
  const expiry = expiryOf(lot);
  return !!expiry && Date.parse(`${expiry}T23:59:59+02:00`) < now;
};
const soonDays = 30;
export const expiresSoon = (expiry: string | undefined, now = Date.now()) =>
  !!expiry && Date.parse(`${expiry}T23:59:59+02:00`) - now < soonDays * 86400000;
/** Accepted on delivery (or recorded before deliveries were inspected), in stock and in date: ready for production. */
export const usable = (lot: Lot, now = Date.now()) => inStock(lot) && !isExpired(lot, now);
/** Soonest expiry first, then oldest delivery: what runs out of date is used before it does. */
const useFirst = (a: Lot, b: Lot) =>
  (expiryOf(a) ?? '9999').localeCompare(expiryOf(b) ?? '9999') || a.observed_at.localeCompare(b.observed_at);

/** What kind of material a recorded lot is. Packing material recorded before labels existed is a container. */
export function kindOf(lot: Lot): MaterialKind {
  if (lot.type === 'ingredient') return 'ingredient';
  return lot.facts.container === false ? 'supply' : 'container';
}

/** The everyday name a lot was recorded under. */
const recordedName = (lot: Lot) => String(lot.facts.ingredient_type ?? lot.facts.name ?? '').trim();

/** Which list item a recorded lot belongs to: its saved key, or a usual item recorded by name in either language. */
export function itemKeyOf(lot: Lot, items: MaterialItem[] = usualMaterials): string {
  const saved = typeof lot.facts.item === 'string' ? lot.facts.item : '';
  if (saved && items.some((i) => i.key === saved)) return saved;
  const name = normal(recordedName(lot));
  const known = items.find((i) => normal(i.name.en) === name || normal(i.name.ar) === name);
  return known?.key ?? `name:${name}`;
}

/** The usual items, the recipe's ingredients, then everything else ever recorded, each once. */
export function materialCatalogue(lots: Lot[], config?: Pick<Config, 'definition'>): MaterialItem[] {
  const items = [...usualMaterials];
  for (const ingredient of config?.definition.recipe?.ingredients ?? []) {
    const names = [normal(ingredient.name.en), normal(ingredient.name.ar)];
    if (items.some((i) => names.includes(normal(i.name.en)) || names.includes(normal(i.name.ar)))) continue;
    items.push({
      key: `name:${normal(ingredient.name.en)}`,
      name: ingredient.name,
      kind: 'ingredient',
      unit: 'kg',
      usual: true,
    });
  }
  for (const lot of [...lots].filter(isMaterial).sort((a, b) => a.observed_at.localeCompare(b.observed_at))) {
    const key = itemKeyOf(lot, items);
    if (items.some((i) => i.key === key)) continue;
    const name = recordedName(lot);
    if (!name) continue;
    const unit = lot.unit === 'L' ? 'L' : lot.unit === 'unit' ? 'unit' : 'kg';
    items.push({ key, name: { en: name, ar: name }, kind: kindOf(lot), unit, usual: false });
  }
  return items;
}

export interface MaterialStock {
  item: MaterialItem;
  /** Lots of this item that can be used now, the one to use first first (soonest expiry, then oldest). */
  lots: Lot[];
  available: number;
  /** What those lots held when they arrived, to show how much of it is left. */
  received: number;
  /** Lots still on the shelf but past their expiry date: never used, only thrown away. */
  expired: Lot[];
  expiredAmount: number;
  /** The soonest expiry date among the usable lots. */
  nextExpiry?: string;
}

const round = (value: number) => Math.round(value * 1000) / 1000;

/** How much of each item is in stock now. */
export function materialStock(lots: Lot[], config?: Pick<Config, 'definition'>, now = Date.now()): MaterialStock[] {
  const items = materialCatalogue(lots, config);
  return items.map((item) => {
    const shelf = lots.filter((l) => isMaterial(l) && inStock(l) && itemKeyOf(l, items) === item.key);
    const mine = shelf.filter((l) => !isExpired(l, now)).sort(useFirst);
    const expired = shelf.filter((l) => isExpired(l, now)).sort(useFirst);
    return {
      item,
      lots: mine,
      available: round(mine.reduce((sum, l) => sum + (l.available ?? 0), 0)),
      received: round(mine.reduce((sum, l) => sum + Math.max(l.initial_quantity ?? 0, l.available ?? 0), 0)),
      expired,
      expiredAmount: round(expired.reduce((sum, l) => sum + (l.available ?? 0), 0)),
      nextExpiry: mine.map(expiryOf).find(Boolean),
    };
  });
}

/** Under a quarter of what arrived is left. */
export const runningLow = (stock: MaterialStock) =>
  stock.available > 0 && stock.received > 0 && stock.available / stock.received < 0.25;

/** The name to show for an item in the reader's language. */
export const itemName = (item: MaterialItem, arabic: boolean) => (arabic ? item.name.ar : item.name.en);

/** The name to show for a recorded material, in the reader's language when it is a usual item. */
export function materialName(lot: Lot, arabic: boolean, items: MaterialItem[] = usualMaterials) {
  const key = itemKeyOf(lot, items);
  const item = items.find((i) => i.key === key);
  return item ? itemName(item, arabic) : recordedName(lot);
}

/** The same for a name alone, such as an ingredient in a batch's totals. */
export function nameInLanguage(name: string, arabic: boolean) {
  const item = usualMaterials.find((i) => [normal(i.name.en), normal(i.name.ar)].includes(normal(name)));
  return item ? itemName(item, arabic) : name;
}

export const currencies = ['USD', 'LBP'] as const;
export type Currency = (typeof currencies)[number];

/** What is checked when a delivery arrives, by kind of item. Every box ticked accepts it; anything else rejects it. */
export const inspectionItems: Record<MaterialKind, { key: string; label: { en: string; ar: string } }[]> = {
  ingredient: [
    { key: 'packaging', label: { en: 'Bags or packs closed and undamaged', ar: 'الأكياس أو العبوات مغلقة وسليمة' } },
    { key: 'clean', label: { en: 'Clean: no insects, mould or dirt', ar: 'نظيف: لا حشرات ولا عفن ولا أوساخ' } },
    { key: 'normal', label: { en: 'Colour and smell are normal', ar: 'اللون والرائحة طبيعيان' } },
    { key: 'date', label: { en: 'Expiry date checked', ar: 'تم التحقق من تاريخ الانتهاء' } },
  ],
  container: [
    { key: 'clean', label: { en: 'Clean and dry inside', ar: 'نظيفة وجافة من الداخل' } },
    { key: 'undamaged', label: { en: 'No cracks, holes or broken seals', ar: 'لا شقوق ولا ثقوب ولا أغطية مكسورة' } },
    { key: 'food', label: { en: 'Made for food', ar: 'مخصصة للطعام' } },
  ],
  supply: [
    { key: 'undamaged', label: { en: 'Undamaged and dry', ar: 'سليمة وجافة' } },
    { key: 'right', label: { en: 'The right item, printed correctly', ar: 'الصنف الصحيح، مطبوع بشكل صحيح' } },
  ],
};

/** A delivery as it was received: who sent it, its own lot number and expiry, what it cost, and the inspection. */
export interface Delivery {
  supplierId: string;
  supplierLot?: string;
  expiryDate?: string;
  price?: number;
  currency?: Currency;
  checklist: Record<string, boolean>;
  /** Why it was rejected, when a box was left unticked. */
  reason?: string;
  /** Already past its expiry date when it arrived: rejected whatever was ticked. */
  expired?: boolean;
}

/** Every box ticked: the delivery is accepted and can be used. Otherwise it is recorded as rejected. */
export const deliveryAccepted = (kind: MaterialKind, checklist: Record<string, boolean>) =>
  inspectionItems[kind].every((i) => checklist[i.key]);

/** The receipt that adds some of an item to stock. Usual items are saved by their English name and their key. */
export function materialReceipt(item: MaterialItem, quantity: number, delivery?: Delivery) {
  return {
    type: item.kind === 'ingredient' ? 'ingredient' : 'packaging_material',
    quantity,
    unit: item.unit,
    ...(delivery ? { supplier_id: delivery.supplierId } : {}),
    facts: {
      name: item.name.en,
      ingredient_type: item.name.en,
      item: item.key.startsWith('name:') ? undefined : item.key,
      ...(item.kind === 'ingredient' ? {} : { container: item.kind === 'container' }),
      ...(delivery
        ? {
            supplier_lot: delivery.supplierLot?.trim() || undefined,
            expiry_date: delivery.expiryDate || undefined,
            ...priceFacts(delivery.price, delivery.currency),
            inspection: delivery.checklist,
            decision: deliveryAccepted(item.kind, delivery.checklist) && !delivery.expired ? 'accepted' : 'rejected',
            decision_reason: delivery.reason?.trim() || undefined,
          }
        : {}),
    },
  };
}

/** What a delivery cost, saved with it: the total paid and its currency. */
export const priceFacts = (price: number | undefined, currency: Currency | undefined) =>
  price !== undefined && Number.isFinite(price) && price >= 0
    ? { price_total: price, currency: currency ?? 'USD' }
    : {};

/** The price of one unit (kg, L or piece) of a delivery, when its price was recorded. */
export function unitPrice(lot: Pick<Lot, 'facts' | 'initial_quantity'>) {
  const total = Number(lot.facts.price_total);
  const quantity = Number(lot.initial_quantity);
  const currency = lot.facts.currency;
  if (!Number.isFinite(total) || total < 0 || !(quantity > 0) || !currencies.includes(currency as Currency))
    return undefined;
  return { price: total / quantity, currency: currency as Currency };
}

/** Money per currency, rounded to cents (dollars) or whole pounds. */
export type Money = Partial<Record<Currency, number>>;
export function addMoney(into: Money, currency: Currency, amount: number) {
  into[currency] = (into[currency] ?? 0) + amount;
  return into;
}
export const roundMoney = (currency: Currency, amount: number) =>
  currency === 'LBP' ? Math.round(amount) : Math.round(amount * 100) / 100;

/** What the stock on the shelf is worth, at what it cost. */
export function stockValue(lots: Lot[], now = Date.now()): Money {
  const value: Money = {};
  for (const lot of lots)
    if ((isMaterial(lot) || lot.type === 'whey') && usable(lot, now)) {
      const each = unitPrice(lot);
      if (each) addMoney(value, each.currency, each.price * (lot.available ?? 0));
    }
  return value;
}

/** What went into a batch cost: each input's share of what its delivery cost. */
export function batchCost(
  data: { lots: Lot[]; edges: { input_lot_id: string; output_lot_id: string; quantity?: number }[] },
  batchId: string,
): Money {
  const cost: Money = {};
  for (const edge of data.edges.filter((e) => e.output_lot_id === batchId)) {
    const input = data.lots.find((l) => l.id === edge.input_lot_id);
    const each = input && unitPrice(input);
    if (each) addMoney(cost, each.currency, each.price * Number(edge.quantity ?? 0));
  }
  return cost;
}

/**
 * Taking some of an item out of stock (lost, or fewer counted than recorded): from the oldest lots first, closing a lot
 * that is emptied. Returns nothing when there is not that much in stock.
 */
export function takeOut(stock: MaterialStock, quantity: number) {
  if (!(quantity > 0) || quantity > stock.available + 1e-9) return undefined;
  const parts: { lot: Lot; quantity: number; close: boolean }[] = [];
  let remaining = quantity;
  for (const lot of stock.lots) {
    if (remaining <= 1e-9) break;
    const take = round(Math.min(remaining, lot.available ?? 0));
    parts.push({ lot, quantity: take, close: take >= (lot.available ?? 0) - 1e-9 });
    remaining = round(remaining - take);
  }
  return parts;
}

/** The shared label every jar gets: one label per packed jar, whichever batch the jar is from (its QR sticker
 * says which). `parts` is where the labels come from, oldest delivery first; undefined when too few are in stock. */
export function labelsForJars(lots: Lot[], jars: number, config?: Pick<Config, 'definition'>) {
  const stock = materialStock(lots, config).find((s) => s.item.key === 'labels')!;
  return { stock, parts: jars > 0 ? takeOut(stock, jars) : [] };
}

/** The labels a packing record took, read safely from its payload: only well-formed parts with a positive count. */
export function labelLots(payload: Record<string, unknown>): { lot_id: string; quantity: number }[] {
  if (!Array.isArray(payload.label_lots)) return [];
  return payload.label_lots.flatMap((part: unknown) => {
    const row = part && typeof part === 'object' ? (part as Record<string, unknown>) : {};
    const quantity = Number(row.quantity);
    return typeof row.lot_id === 'string' && Number.isInteger(quantity) && quantity > 0
      ? [{ lot_id: row.lot_id, quantity }]
      : [];
  });
}

/** A delivery's inspection decision, saved on the receipt: rejected ones never enter stock. Whey has its own review. */
export function receiptState(payload: Record<string, unknown>) {
  const facts = payload.facts && typeof payload.facts === 'object' ? (payload.facts as Record<string, unknown>) : {};
  if (payload.type === 'whey') return 'received';
  return facts.decision === 'rejected' ? 'rejected' : facts.decision === 'accepted' ? 'accepted' : 'received';
}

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
  /** Lots of this item that can still be used, oldest first: the ones to use up first. */
  lots: Lot[];
  available: number;
  /** What those lots held when they arrived, to show how much of it is left. */
  received: number;
}

const round = (value: number) => Math.round(value * 1000) / 1000;

/** How much of each item is in stock now. */
export function materialStock(lots: Lot[], config?: Pick<Config, 'definition'>): MaterialStock[] {
  const items = materialCatalogue(lots, config);
  return items.map((item) => {
    const mine = lots
      .filter((l) => isMaterial(l) && inStock(l) && itemKeyOf(l, items) === item.key)
      .sort((a, b) => a.observed_at.localeCompare(b.observed_at));
    return {
      item,
      lots: mine,
      available: round(mine.reduce((sum, l) => sum + (l.available ?? 0), 0)),
      received: round(mine.reduce((sum, l) => sum + Math.max(l.initial_quantity ?? 0, l.available ?? 0), 0)),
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

/** The receipt that adds some of an item to stock. Usual items are saved by their English name and their key. */
export function materialReceipt(item: MaterialItem, quantity: number) {
  return {
    type: item.kind === 'ingredient' ? 'ingredient' : 'packaging_material',
    quantity,
    unit: item.unit,
    facts: {
      name: item.name.en,
      ingredient_type: item.name.en,
      item: item.key.startsWith('name:') ? undefined : item.key,
      ...(item.kind === 'ingredient' ? {} : { container: item.kind === 'container' }),
    },
  };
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

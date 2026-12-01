// Everyday names for lots ("Kishk · 27 Nov 10:15") instead of codes like KB-AKR01-261027-002.
// A name never changes: it is built from the moment the record was made, not from today's date and not from
// how many similar records exist. A batch that takes ten days keeps one name, and a colleague's records that
// arrive later from another phone cannot renumber the ones already on screen.
import type { Lot, Supplier } from '../lib/domain';

export interface NameWords {
  whey: string;
  batch: string;
  packaging: string;
  material: string;
  today: string;
  yesterday: string;
}
const zone = 'Asia/Beirut';
const dayOf = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: zone });
/** Western digits by default (PRD 11.2), with the person's month names. */
const localeOf = (language: string) => (language === 'ar' ? 'ar-LB-u-nu-latn' : 'en-GB');

/** Today, yesterday, a weekday within the last week, otherwise the date: for "when" phrases, never for names. */
export function dayLabel(iso: string, now: Date, language: string, words: Pick<NameWords, 'today' | 'yesterday'>) {
  const day = dayOf(iso),
    today = dayOf(now.toISOString());
  const ago = Math.round((Date.parse(today) - Date.parse(day)) / 86400000);
  if (ago === 0) return words.today;
  if (ago === 1) return words.yesterday;
  const locale = language === 'ar' ? 'ar-LB-u-nu-latn' : 'en-GB';
  if (ago > 1 && ago < 7) return new Date(iso).toLocaleDateString(locale, { weekday: 'long', timeZone: zone });
  return new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'short', timeZone: zone });
}

/** "27 Nov 10:15": the date and time a record was made, in Beirut time. */
export function madeAt(iso: string, language: string) {
  const locale = localeOf(language);
  const date = new Date(iso);
  const day = date.toLocaleDateString(locale, { day: 'numeric', month: 'short', timeZone: zone });
  const time = date.toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: zone,
  });
  return `${day} ${time}`;
}

export function friendlyName(
  lot: Lot,
  _lots: Lot[],
  suppliers: Supplier[],
  _now: Date,
  language: string,
  words: NameWords,
) {
  const kind =
    lot.type === 'whey'
      ? words.whey
      : lot.type === 'batch'
        ? words.batch
        : lot.type === 'packaging'
          ? words.packaging
          : words.material;
  const supplier = lot.type === 'whey' ? suppliers.find((s) => s.id === lot.supplier_id)?.name : undefined;
  return `${kind} · ${madeAt(lot.observed_at, language)}${supplier ? ` · ${supplier}` : ''}`;
}

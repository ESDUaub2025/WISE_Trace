/** Western digits are the default; an explicit preference affects Arabic views. */
export function digitSystem(language: string): 'latn' | 'arab' {
  return language.startsWith('ar') &&
    typeof localStorage !== 'undefined' &&
    localStorage.getItem('wise-digits') === 'arab'
    ? 'arab'
    : 'latn';
}
export function formatNumber(value: number, language: string, options: Intl.NumberFormatOptions = {}) {
  return new Intl.NumberFormat(language, { ...options, numberingSystem: digitSystem(language) }).format(value);
}
/** The app's two locales: British day-month order, and Lebanese month names in Arabic. */
const localeFor = (language: string) => (language.startsWith('ar') ? 'ar-LB' : 'en-GB');
export function formatLocalDate(value: string, language: string) {
  return new Intl.DateTimeFormat(localeFor(language), {
    numberingSystem: digitSystem(language),
    timeZone: 'Asia/Beirut',
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(value));
}

const easternDigits = /[\u0660-\u0669\u06f0-\u06f9]/g;
/**
 * Reads a number the way people type it on a phone (PRD 11.2: both digit styles):
 * Arabic-Indic digits, the Arabic decimal mark, a decimal comma, spaces.
 * A comma followed by groups of exactly three digits is a thousands separator ("12,500" = 12500);
 * any other single comma is a decimal mark ("12,5" = 12.5).
 * Returns undefined for an empty box and NaN for text that is not a number.
 */
export function parseTypedNumber(text: string): number | undefined {
  let value = text
    .replace(easternDigits, (d) => String((d.charCodeAt(0) & 0xf) % 10))
    .replace(/\u066b/g, '.')
    .replace(/[\u066c\s\u00a0\u202f]/g, '');
  if (!value) return undefined;
  if (value.includes(',') && value.includes('.')) value = value.replace(/,/g, '');
  else if (/^-?\d{1,3}(,\d{3})+$/.test(value)) value = value.replace(/,/g, '');
  else if ((value.match(/,/g) ?? []).length === 1) value = value.replace(',', '.');
  return /^-?(\d+\.?\d*|\.\d+)$/.test(value) ? Number(value) : NaN;
}

/** A calendar day stored as YYYY-MM-DD (a best-before date), written the way people read dates. */
export function formatDay(day: string, language: string) {
  const date = new Date(`${day}T12:00:00Z`);
  if (!Number.isFinite(date.getTime())) return day;
  return new Intl.DateTimeFormat(localeFor(language), {
    numberingSystem: digitSystem(language),
    timeZone: 'Asia/Beirut',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

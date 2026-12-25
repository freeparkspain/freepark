import { getLanguage, t } from './index';

// ─── Numbers, clock and dates in the app's language (pure) ───────────────────
// Written by hand instead of with Intl: the same result on every phone.

/** "1.4" → "1,4" everywhere but in English. */
export function formatDecimal(value: number, digits: number): string {
  const text = value.toFixed(digits);
  return getLanguage() === 'en' ? text : text.replace('.', ',');
}

const pad2 = (value: number) => value.toString().padStart(2, '0');

/** Time of day: "4:47 PM" in English, "16:47" in the other languages. */
export function formatClock(date: Date): string {
  const hours = date.getHours();
  const minutes = pad2(date.getMinutes());
  if (getLanguage() !== 'en') return `${hours}:${minutes}`;
  return `${hours % 12 === 0 ? 12 : hours % 12}:${minutes} ${hours >= 12 ? 'PM' : 'AM'}`;
}

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A calendar day given as "2026-12-02", the way the language writes it. */
export function formatDay(isoDay: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay);
  if (!match) return isoDay;
  const [, year, month, day] = match;
  switch (getLanguage()) {
    case 'ru':
    case 'de': return `${day}.${month}.${year}`;
    case 'es':
    case 'fr': return `${day}/${month}/${year}`;
    default:   return `${Number(day)} ${EN_MONTHS[Number(month) - 1] ?? month} ${year}`;
  }
}

/** "25 min", "1 h 20 min", "2 h". */
export function formatMinutes(totalMinutes: number): string {
  const total = Math.max(0, Math.round(totalMinutes));
  if (total < 60) return t('{minutes} min', { minutes: total });
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return minutes > 0 ? t('{hours} h {minutes} min', { hours, minutes }) : t('{hours} h', { hours });
}

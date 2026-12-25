import type { Language } from './languages';

// ─── Plural forms (pure) ─────────────────────────────────────────────────────
// Own rules instead of Intl.PluralRules, which not every Hermes build has.

export interface PluralForms {
  one:   string;
  /** Russian 2–4. */
  few?:  string;
  /** Russian 0, 5–20. */
  many?: string;
  /** Everything else (Russian: fractions). */
  other: string;
}

export function pluralForm(language: Language, count: number): keyof PluralForms {
  if (language === 'ru') {
    if (!Number.isInteger(count)) return 'other';
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 === 1 && mod100 !== 11) return 'one';
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'few';
    return 'many';
  }
  // French: 0, 1 and 1.5 are singular.
  if (language === 'fr') return Math.abs(count) < 2 ? 'one' : 'other';
  return count === 1 ? 'one' : 'other';
}

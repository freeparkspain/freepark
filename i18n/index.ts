import { DEFAULT_LANGUAGE, Language } from './languages';
import { MessageKey, PluralKey, TextKey, Dictionary } from './dictionary';
import { PluralForms, pluralForm } from './plural';
import { enPlurals } from './locales/en';
import { es } from './locales/es';
import { de } from './locales/de';
import { fr } from './locales/fr';
import { ru } from './locales/ru';

// ─── Translation (pure, no React) ────────────────────────────────────────────
// t('English text', { name }) → the text in the current language. The language
// is a module value so that code outside React (navigation, voice, trip
// controller, data layer) speaks it too; App remounts the UI when it changes.

export type { MessageKey, PluralKey, TextKey } from './dictionary';
export type { Language, LanguageSetting } from './languages';

export type MessageParams = Readonly<Record<string, string | number>>;

const DICTIONARIES: Readonly<Record<Exclude<Language, 'en'>, Dictionary>> = { ru, es, de, fr };

let current: Language = DEFAULT_LANGUAGE;

export function setLanguage(language: Language): void {
  current = language;
}

export function getLanguage(): Language {
  return current;
}

/** 'Parking|button' → 'Parking' (the context after | is for translators). */
export function englishText(key: string): string {
  const bar = key.indexOf('|');
  return bar < 0 ? key : key.slice(0, bar);
}

function fill(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

export function t(key: TextKey, params?: MessageParams): string {
  return fill(current === 'en' ? englishText(key) : DICTIONARIES[current][key] as string, params);
}

/**
 * Counted text: picks the plural form for `count` and fills {count}. `shown`
 * replaces the number in the text when it is formatted ("1,4").
 */
export function tn(key: PluralKey, count: number, params?: MessageParams, shown?: string): string {
  const forms: PluralForms = current === 'en' ? enPlurals[key] : DICTIONARIES[current][key] as PluralForms;
  const template = forms[pluralForm(current, count)] ?? forms.other;
  return fill(template, { count: shown ?? count, ...params });
}


/** All keys — for tests. */
export const MESSAGE_KEYS = Object.keys(es) as MessageKey[];
export const ALL_DICTIONARIES = DICTIONARIES;

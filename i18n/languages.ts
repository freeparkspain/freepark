// ─── Languages of the app (pure) ─────────────────────────────────────────────

export const LANGUAGES = ['en', 'ru', 'es', 'de', 'fr'] as const;
export type Language = (typeof LANGUAGES)[number];

/** The user's choice; 'auto' = the language of the phone. */
export type LanguageSetting = 'auto' | Language;
export const LANGUAGE_SETTINGS: readonly LanguageSetting[] = ['auto', ...LANGUAGES];

export const DEFAULT_LANGUAGE: Language = 'en';

/** Each language in its own words, so it can always be found again. */
export const LANGUAGE_NAMES: Readonly<Record<Language, string>> = {
  en: 'English',
  ru: 'Русский',
  es: 'Español',
  de: 'Deutsch',
  fr: 'Français',
};

/** BCP-47 tags: dates, and the language Valhalla writes its instructions in. */
export const LANGUAGE_TAGS: Readonly<Record<Language, string>> = {
  en: 'en-US',
  ru: 'ru-RU',
  es: 'es-ES',
  de: 'de-DE',
  fr: 'fr-FR',
};

/** Voices to look for, best first. */
export const VOICE_TAGS: Readonly<Record<Language, readonly string[]>> = {
  en: ['en-US', 'en-GB', 'en'],
  ru: ['ru-RU', 'ru'],
  es: ['es-ES', 'es'],
  de: ['de-DE', 'de'],
  fr: ['fr-FR', 'fr'],
};

// Phones in the other languages of Spain: Spanish is closer than English.
const SPANISH_FALLBACK: readonly string[] = ['ca', 'gl', 'eu', 'ast'];

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value);
}

export function isLanguageSetting(value: unknown): value is LanguageSetting {
  return value === 'auto' || isLanguage(value);
}

/** 'ru_RU', 'es-419', 'de' … → the app's language; anything else → English. */
export function languageFromTag(tag: string | null | undefined): Language {
  const base = (tag ?? '').toLowerCase().split(/[-_]/)[0];
  if (isLanguage(base)) return base;
  return SPANISH_FALLBACK.includes(base) ? 'es' : DEFAULT_LANGUAGE;
}

export function resolveLanguage(setting: LanguageSetting, deviceTag: string | null | undefined): Language {
  return setting === 'auto' ? languageFromTag(deviceTag) : setting;
}

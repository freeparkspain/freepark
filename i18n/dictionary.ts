import type { es } from './locales/es';
import type { PluralForms } from './plural';

/** Every text of the app, by its English original. */
export type MessageKey = keyof typeof es;

/** Texts whose wording depends on a count — use tn(), not t(). */
export type PluralKey = { [K in MessageKey]: (typeof es)[K] extends string ? never : K }[MessageKey];
export type TextKey = Exclude<MessageKey, PluralKey>;

/** A complete translation: exactly the same keys as Spanish. */
export type Dictionary = { readonly [K in MessageKey]: (typeof es)[K] extends string ? string : PluralForms };

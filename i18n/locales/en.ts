import type { PluralForms } from '../plural';

// English texts ARE the message keys (see es.ts); only counted texts need forms.
export const enPlurals = {
  '{count} meters|spoken': { one: '{count} meter', other: '{count} meters' },
  '{count} kilometers|spoken': { one: '{count} kilometer', other: '{count} kilometers' },
  '{count} days ago': { one: '{count} day ago', other: '{count} days ago' },
  '{count} months ago': { one: '{count} month ago', other: '{count} months ago' },
  '{count} years ago': { one: '{count} year ago', other: '{count} years ago' },
  'in {count} days ({date})': { one: 'in {count} day ({date})', other: 'in {count} days ({date})' },
  '{count} minutes walk from your destination': { one: '{count} minute walk from your destination', other: '{count} minutes walk from your destination' },
  '{count} spaces': { one: '{count} space', other: '{count} spaces' },
} satisfies Record<string, PluralForms>;

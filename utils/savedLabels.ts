import { ALL_DICTIONARIES, TextKey, englishText, t } from '../i18n';

// Recent places and the parked car keep the text shown when they were saved.
// When that text is one of the app's own words ("Street parking", "Dropped
// pin") rather than a real name, show it in the language used now.
const OWN_LABELS: readonly TextKey[] = [
  'Parking', 'Street parking', 'Underground garage', 'Multi-storey car park', 'Garage', 'Car park', 'Dropped pin',
  'your destination',
];

let keyByLabel: Map<string, TextKey> | null = null;

export function localizeSavedLabel(label: string): string {
  if (!keyByLabel) {
    keyByLabel = new Map();
    for (const key of OWN_LABELS) {
      for (const text of [englishText(key), ...Object.values(ALL_DICTIONARIES).map((d) => d[key])]) {
        // First wins: French says "Parking" for 'Parking', Spanish never does.
        if (typeof text === 'string' && !keyByLabel.has(text)) keyByLabel.set(text, key);
      }
    }
  }
  const key = keyByLabel.get(label);
  return key ? t(key) : label;
}

import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import { ALL_DICTIONARIES, Language, MESSAGE_KEYS, TextKey, englishText, setLanguage, t, tn } from '../i18n';
import { formatClock, formatDay, formatDecimal } from '../i18n/format';
import { languageFromTag, resolveLanguage } from '../i18n/languages';
import { enPlurals } from '../i18n/locales/en';
import { PluralForms, pluralForm } from '../i18n/plural';
import { formatDistance, formatDuration, formatEta, spokenDistance } from '../navigation/format';
import { generateInstruction } from '../services/navigation/instructionGenerator';
import { parkingDisplayName, parkingKindGroup, parkingKindLabel } from '../utils/parking';
import { localizeSavedLabel } from '../utils/savedLabels';
import { TONE_EXPLANATIONS, TONE_ORDER, TONE_STYLES } from '../constants/feeTheme';

type Translated = keyof typeof ALL_DICTIONARIES;
const TRANSLATED = Object.keys(ALL_DICTIONARIES) as Translated[];
const ROOT = path.join(__dirname, '..');

const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort().join(' ');
const formsOf = (value: string | PluralForms): string[] =>
  (typeof value === 'string' ? [value] : Object.values(value).filter((v): v is string => typeof v === 'string'));

afterEach(() => setLanguage('en'));

describe('dictionaries', () => {
  it.each(TRANSLATED)('%s: every text is there, with the same placeholders', (language) => {
    const dictionary = ALL_DICTIONARIES[language];
    expect(Object.keys(dictionary).sort()).toEqual([...MESSAGE_KEYS].sort());
    for (const key of MESSAGE_KEYS) {
      for (const text of formsOf(dictionary[key])) {
        expect(text.trim()).toBe(text);
        expect(text.length).toBeGreaterThan(0);
        expect({ key, found: placeholders(text) }).toEqual({ key, found: placeholders(key) });
      }
    }
  });

  it('Russian has all its plural forms; English covers every counted text', () => {
    const counted = MESSAGE_KEYS.filter((key) => typeof ALL_DICTIONARIES.ru[key] !== 'string');
    expect(Object.keys(enPlurals).sort()).toEqual([...counted].sort());
    for (const key of counted) {
      expect(Object.keys(ALL_DICTIONARIES.ru[key]).sort()).toEqual(['few', 'many', 'one', 'other']);
    }
  });

  it('has no text the app no longer uses', () => {
    const files = sourceFiles().map((file) => fs.readFileSync(file, 'utf8')).join('\n');
    const unescape = (key: string) => key.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const unused = MESSAGE_KEYS.filter((key) =>
      !files.includes(`'${unescape(key)}'`) && !files.includes(`"${key}"`));
    expect(unused).toEqual([]);
  });
});

describe('no English text is written straight into the screens', () => {
  const TEXT_PROPS = new Set(['accessibilityLabel', 'accessibilityHint', 'placeholder', 'title', 'label', 'value', 'emptyText', 'goLabel']);
  const looksLikeText = (text: string) => /[A-Za-z]{2,}/.test(text);

  it.each(['components', 'screens', 'app'])('%s', (folder) => {
    const found: string[] = [];
    for (const file of sourceFiles([folder]).filter((name) => name.endsWith('.tsx'))) {
      const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const report = (node: ts.Node, text: string) => {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        found.push(`${path.relative(ROOT, file)}:${line + 1} ${text.trim()}`);
      };
      const visit = (node: ts.Node): void => {
        if (ts.isJsxText(node) && looksLikeText(node.text)) report(node, node.text);
        if (ts.isJsxAttribute(node) && node.initializer && ts.isStringLiteral(node.initializer)
          && TEXT_PROPS.has(node.name.getText()) && looksLikeText(node.initializer.text)) report(node, node.initializer.text);
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(found).toEqual([]);
  });
});

describe('language choice', () => {
  it('reads the phone language, falls back to English', () => {
    expect(['ru-ES', 'ru_RU', 'es-419', 'de_AT', 'fr-CA', 'en-GB'].map(languageFromTag)).toEqual(['ru', 'ru', 'es', 'de', 'fr', 'en']);
    expect(['ca-ES', 'gl_ES', 'eu'].map(languageFromTag)).toEqual(['es', 'es', 'es']);
    expect([null, '', 'zh-Hans', 'C'].map(languageFromTag)).toEqual(['en', 'en', 'en', 'en']);
  });

  it('the user’s own choice wins over the phone', () => {
    expect(resolveLanguage('auto', 'de-DE')).toBe('de');
    expect(resolveLanguage('fr', 'de-DE')).toBe('fr');
  });
});

describe('texts', () => {
  it('hides the translator context and keeps an unknown placeholder visible', () => {
    expect(englishText('Parking|button')).toBe('Parking');
    expect(t('Parking|button')).toBe('Parking');
    expect(t('Drive to {place}', {})).toBe('Drive to {place}');
  });

  it('never re-reads placeholders inside a value', () => {
    expect(t('Drive to {place}', { place: '{place} $& bar' })).toBe('Drive to {place} $& bar');
  });

  it('counts in Russian', () => {
    const form = (n: number) => pluralForm('ru', n);
    expect([1, 21, 101].map(form)).toEqual(['one', 'one', 'one']);
    expect([2, 4, 23].map(form)).toEqual(['few', 'few', 'few']);
    expect([0, 5, 11, 12, 14, 20, 111].map(form)).toEqual(['many', 'many', 'many', 'many', 'many', 'many', 'many']);
    expect(form(1.4)).toBe('other');
    setLanguage('ru');
    expect([1, 3, 12].map((n) => tn('{count} days ago', n))).toEqual(['1 день назад', '3 дня назад', '12 дней назад']);
  });
});

describe('numbers, time and distance', () => {
  const at = new Date(2026, 11, 5, 16, 7);

  it('English stays as it was', () => {
    expect([formatDistance(1400), formatDuration(4800), formatEta(0, at), formatDay('2026-12-05')])
      .toEqual(['1.4 km', '1 h 20 min', '4:07 PM', '5 Dec 2026']);
  });

  it.each<[Language, string[]]>([
    ['ru', ['350 м', '1,4 км', '1 ч 20 мин', '16:07', '05.12.2026']],
    ['es', ['350 m', '1,4 km', '1 h 20 min', '16:07', '05/12/2026']],
    ['de', ['350 m', '1,4 km', '1 Std. 20 Min.', '16:07', '05.12.2026']],
    ['fr', ['350 m', '1,4 km', '1 h 20 min', '16:07', '05/12/2026']],
  ])('%s', (language, expected) => {
    setLanguage(language);
    expect([formatDistance(350), formatDistance(1400), formatDuration(4800), formatEta(0, at), formatDay('2026-12-05')])
      .toEqual(expected);
    expect(formatDecimal(0.5, 1)).toBe('0,5');
    expect(formatClock(new Date(2026, 0, 1, 0, 5))).toBe('0:05');
  });

  it.each<[Language, string[]]>([
    ['en', ['1 meter', '200 meters', '1 kilometer', '1.4 kilometers', '12 kilometers']],
    ['ru', ['1 метр', '200 метров', '1 километр', '1,4 километра', '12 километров']],
    ['es', ['1 metro', '200 metros', '1 kilómetro', '1,4 kilómetros', '12 kilómetros']],
    ['de', ['1 Meter', '200 Metern', '1 Kilometer', '1,4 Kilometern', '12 Kilometern']],
    ['fr', ['1 mètre', '200 mètres', '1 kilomètre', '1,4 kilomètre', '12 kilomètres']],
  ])('spoken in %s', (language, expected) => {
    setLanguage(language);
    expect([1, 200, 1000, 1400, 12_300].map(spokenDistance)).toEqual(expected);
  });
});

describe('turn instructions', () => {
  const MANEUVERS = ['depart', 'arrive', 'turn', 'continue', 'new name', 'merge', 'on ramp', 'off ramp', 'fork', 'end of road',
    'roundabout', 'rotary', 'roundabout turn', 'something new'];
  const MODIFIERS = [null, 'left', 'right', 'slight left', 'slight right', 'sharp left', 'sharp right', 'straight', 'uturn'];

  it.each(TRANSLATED)('%s: every maneuver is translated and names the street', (language) => {
    for (const type of MANEUVERS) {
      for (const modifier of MODIFIERS) {
        for (const streetName of [null, 'Calle Larios']) {
          for (const exit of [null, 2, 11]) {
            const input = { type, modifier, streetName, exit };
            setLanguage('en');
            const english = generateInstruction(input);
            setLanguage(language);
            const text = generateInstruction(input);
            expect(text).not.toBe(english);
            expect(text).not.toMatch(/[{}]|undefined|\b(turn|the|onto|exit)\b/i);
            if (streetName && type !== 'arrive') expect(text).toContain(streetName);
          }
        }
      }
    }
  });

  it('reads naturally in Russian', () => {
    setLanguage('ru');
    expect(generateInstruction({ type: 'turn', modifier: 'left', streetName: 'Calle Larios' })).toBe('Поверните налево на Calle Larios');
    expect(generateInstruction({ type: 'new name', streetName: 'Calle Larios' })).toBe('Продолжайте движение по Calle Larios');
    expect(generateInstruction({ type: 'roundabout', exit: 2 })).toBe('На кольце сверните на второй съезд');
  });
});

describe('kinds of parking', () => {
  it('the type filter does not depend on the language', () => {
    const tags: Record<string, string>[] = [{ parking: 'street_side' }, { parking: 'underground' }, { parking: 'multi-storey' }, { parking: 'surface' }, {}];
    const groups = tags.map(parkingKindGroup);
    for (const language of TRANSLATED) {
      setLanguage(language);
      expect(tags.map(parkingKindGroup)).toEqual(groups);
      expect(parkingKindLabel({ parking: 'street_side' })).not.toBe('Street parking');
    }
  });

  it('a saved own word follows the language, a real name stays', () => {
    setLanguage('de');
    const saved = parkingDisplayName({ id: 'w1', position: { latitude: 0, longitude: 0 }, tags: { parking: 'street_side' }, polygon: null, polyline: null });
    setLanguage('ru');
    expect(localizeSavedLabel(saved)).toBe('Парковка на улице');
    expect(localizeSavedLabel('Street parking')).toBe('Парковка на улице');
    expect(localizeSavedLabel('Calle Larios')).toBe('Calle Larios');
  });
});

// A translation must not promise more than the English text: these words keep
// "free" (of charge) from being read as certain, or as "a space is available".
describe('trust wording in every language', () => {
  const QUALIFIER: Record<Translated, { notVerified: RegExp; customers: RegExp; free: RegExp; vacant: RegExp }> = {
    ru: { notVerified: /не проверено/i, customers: /клиент/i, free: /бесплатн/i, vacant: /свободн/i },
    es: { notVerified: /sin verificar/i, customers: /clientes/i, free: /gratis/i, vacant: /\blibre/i },
    de: { notVerified: /ungeprüft|nicht geprüft/i, customers: /kunden/i, free: /kostenlos/i, vacant: /\bfrei\b/i },
    fr: { notVerified: /non vérifié/i, customers: /clients/i, free: /gratuit/i, vacant: /\blibre/i },
  };

  it.each(TRANSLATED)('%s', (language) => {
    setLanguage(language);
    const { notVerified, customers, free, vacant } = QUALIFIER[language];
    expect(t(TONE_STYLES.likely.label)).toMatch(notVerified);
    expect(t(TONE_EXPLANATIONS.likely.title)).toMatch(notVerified);
    expect(t('Free · not verified — check the signs')).toMatch(notVerified);
    expect(t(TONE_STYLES.customers.label)).toMatch(customers);
    for (const tone of ['unknown', 'review', 'paid', 'customers'] as const) {
      expect(t(TONE_STYLES[tone].label)).not.toMatch(free);
    }
    // Seven different statuses stay seven different labels.
    expect(new Set(TONE_ORDER.map((tone) => t(TONE_STYLES[tone].label))).size).toBe(TONE_ORDER.length);
    // The word for an EMPTY space only where the app says it does not know.
    const aboutVacancy: TextKey[] = [
      'FreePark shows where parking exists and what the rules are — not whether a space is free right now.',
      'FreePark shows where parking exists. It does not know whether a space is free right now.',
    ];
    const vacancy = MESSAGE_KEYS.filter((key) => formsOf(ALL_DICTIONARIES[language][key]).some((text) => vacant.test(text)));
    expect(vacancy.sort()).toEqual([...aboutVacancy].sort());
  });
});

function sourceFiles(folders = ['app', 'components', 'constants', 'hooks', 'i18n', 'navigation', 'screens', 'services', 'utils']): string[] {
  const files: string[] = [];
  const walk = (folder: string): void => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'locales') walk(full);
      } else if (/\.tsx?$/.test(entry.name)) {
        files.push(full);
      }
    }
  };
  for (const folder of folders) walk(path.join(ROOT, folder));
  return files;
}

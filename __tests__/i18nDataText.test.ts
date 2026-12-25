import { Language, setLanguage } from '../i18n';
import { matchDataText, translateDataParagraph, translateDataText, translateMaxStay, translateSchedule } from '../i18n/dataText';
import { parseParkingSnapshot } from '../services/parking/bundledParkings';
import { describeAccess, describeFeeRule, describeMaxStay, humanizeSchedule } from '../shared/parking/describe';
import { evaluateAtArrival } from '../shared/parking/eligibility';
import { AccessLevel, Observation, ResolvedFeeInfo, SourceClaim } from '../shared/parking/model';
import { classifyOsmTags } from '../shared/parking/osmClassifier';
import { PendingReportSignal, resolveFeeStatus } from '../shared/parking/resolver';

// shared/ explains the rules in English; i18n/dataText.ts recognises those
// sentences. Here the REAL rules run over real and made-up data: a sentence
// nobody translated fails the test instead of showing up in English on a phone.

const NOW = Date.parse('2026-10-12T10:00:00Z'); // Monday noon in Málaga
const DAY_MS = 86_400_000;
const daysAgo = (days: number) => new Date(NOW - days * DAY_MS).toISOString();
const ARRIVALS = [0, 9, 14, 6 * 24].map((hours) => NOW + hours * 3_600_000);
const LANGUAGES: Exclude<Language, 'en'>[] = ['ru', 'es', 'de', 'fr'];

function observation(data: SourceClaim, extra: Partial<Observation> = {}): Observation {
  return {
    sourceId: 'osm', sourceKind: 'osm', sourceName: 'OpenStreetMap', externalId: 'w1', url: null, license: null, attribution: null,
    reliability: 0.6, data, observedAt: daysAgo(400), fetchedAt: daysAgo(1), surveyedAt: null, active: true,
    refreshTtlDays: 14, confirmTtlDays: 730, ...extra,
  };
}
const official = (tags: Record<string, string>, extra: Partial<Observation> = {}) => observation(classifyOsmTags(tags, NOW), {
  sourceId: 'city', sourceKind: 'official', sourceName: 'Ayuntamiento de Málaga', reliability: 0.9, observedAt: daysAgo(30), ...extra,
});

const TAGS: Record<string, string>[] = [
  {}, { fee: 'yes' }, { fee: 'no' }, { fee: 'donation' }, { fee: 'unknown' }, { fee: 'interval' }, { fee: 'Mo-Fr 09:00-20:00' }, { fee: 'maybe' },
  { fee: 'no', 'fee:conditional': 'yes @ (Mo-Fr 09:00-14:00)' }, { fee: 'yes', 'fee:conditional': 'no @ (Sa 14:00-24:00; Su)' },
  { fee: 'yes', 'fee:conditional': 'no @ (PH)' }, { 'fee:conditional': 'yes @ (Mo-Fr 09:00-14:00)' }, { 'fee:conditional': 'garbage' },
  { fee: 'yes', 'fee:conditional': 'half @ (Mo-Fr 09:00-14:00)' }, { fee: 'yes', 'fee:conditional': 'no @ (stay < 30 minutes)' },
  { fee: 'yes', 'fee:conditional': 'no @ (residents)' }, { charge: '1 EUR/hour' },
  { 'parking:left:fee': 'yes', 'parking:right:fee': 'no' }, { 'parking:both:fee': 'no' },
  { 'parking:condition:left': 'free', 'parking:condition:right': 'ticket' }, { 'parking:condition:both': 'ticket' },
  { 'parking:condition:both': 'ticket', 'parking:condition:both:time_interval': 'Mo-Fr 09:00-14:00', 'parking:condition:both:default': 'free' },
  { 'parking:condition:both': 'ticket', 'parking:condition:both:time_interval': 'whenever', 'parking:condition:both:default': 'free' },
  { fee: 'no', maxstay: '2 hours' }, { fee: 'no', maxstay: 'unlimited' }, { fee: 'no', maxstay: 'a while' },
  { fee: 'no', 'maxstay:conditional': '90 min @ (Mo-Fr 09:00-14:00)' }, { fee: 'no', 'maxstay:conditional': 'nonsense' },
  { fee: 'no', 'maxstay:conditional': 'long @ (Mo-Fr 09:00-14:00)' }, { fee: 'no', 'parking:both:authentication:disc': 'yes' }, { fee: 'no', 'authentication:disc': 'yes' },
  { fee: 'no', opening_hours: 'Mo-Fr 08:00-10:00' }, { fee: 'no', opening_hours: 'sunrise-sunset' }, { fee: 'no', opening_hours: 'Mo-Su 00:00-24:00; PH off' },
  ...['customers', 'permit', 'residents', 'private', 'no', 'yes'].flatMap((access): Record<string, string>[] => [{ fee: 'no', access }, { 'parking:both:access': access }]),
];
const REAL_TAGS = parseParkingSnapshot(require('../data/osm/malaga-parking.json') as unknown)!.parkings.map((parking) => parking.tags);

/** Every sentence the rules can say about these parkings. */
function sentencesOf(infos: ResolvedFeeInfo[], minStays: number[]): Set<string> {
  const said = new Set<string>();
  for (const info of infos) {
    const lines = [...info.reasons, ...info.conflicts, ...describeFeeRule(info.feeRule), ...info.sources.flatMap((source) => source.evidence)];
    for (const arrivalMs of ARRIVALS) {
      for (const minStayMinutes of minStays) {
        lines.push(...evaluateAtArrival(info, { arrivalMs, minStayMinutes, nowMs: NOW, timeZone: 'Europe/Madrid' }).reasons);
      }
    }
    lines.forEach((line) => said.add(line));
  }
  return said;
}

const PENDING: PendingReportSignal[][] = [[], [{ claim: 'paid', distinctReporters: 4 }], [{ claim: 'free', distinctReporters: 1 }]];
const madeUp = TAGS.flatMap((tags) => {
  const osm = observation(classifyOsmTags(tags, NOW));
  return [
    ...PENDING.map((pending) => resolveFeeStatus([osm], pending, { nowMs: NOW })),
    resolveFeeStatus([observation(osm.data, { fetchedAt: daysAgo(100) })], [], { nowMs: NOW }),
    ...['yes', 'no'].map((fee) => resolveFeeStatus([osm, official({ fee })], [], { nowMs: NOW })),
    resolveFeeStatus([official(tags, { fetchedAt: daysAgo(900), observedAt: daysAgo(900) })], [], { nowMs: NOW }),
    resolveFeeStatus([official(tags)], [], { nowMs: NOW }),
  ];
});
const sentences = [...sentencesOf([
  ...madeUp,
  resolveFeeStatus([], [], { nowMs: NOW }),
  ...REAL_TAGS.map((tags) => resolveFeeStatus([observation(classifyOsmTags(tags, NOW))], [], { nowMs: NOW })),
], [60, 240])];

/** "OSM fee=yes" — the tag itself, shown as it is written in OpenStreetMap. */
const RAW_TAG = /^OSM [\w:<>]+(?: time_interval)?=.*$/;

afterEach(() => setLanguage('en'));

describe('sentences of the parking rules', () => {
  it('covers a wide range of them', () => {
    expect(sentences.length).toBeGreaterThan(80);
  });

  it.each(LANGUAGES)('%s: every sentence is translated', (language) => {
    setLanguage(language);
    const missed = sentences.filter((text) => matchDataText(text) === null && !RAW_TAG.test(text));
    expect(missed).toEqual([]);
    for (const text of sentences) {
      expect(translateDataText(text)).not.toMatch(/[{}]|undefined|\b(the|this|which|signs|Paid|Free|Closed)\b/);
    }
  });

  it('English is shown exactly as the rules say it', () => {
    for (const text of sentences) expect(translateDataText(text)).toBe(text);
  });

  it('free and paid are never swapped', () => {
    setLanguage('ru');
    expect(describeFeeRule({ base: 'paid', overrides: [{ claim: 'free', schedule: 'Mo-Fr 14:00-16:00' }], unresolvedVariation: false }).map(translateDataText))
      .toEqual(['Платно. Бесплатно только: Пн–Пт 14:00–16:00']);
    expect(translateDataText('Paid at 11:30; free from 14:00.')).toBe('В 11:30 платно; бесплатно с 14:00.');
    expect(translateDataText('3 recent user reports say this parking is paid (awaiting moderation).'))
      .toBe('Недавние сообщения пользователей (3): платно (ждут модерации).');
    expect(translateDataText('OpenStreetMap: free')).toBe('OpenStreetMap: бесплатно');
  });

  it('an unknown sentence stays as it is', () => {
    setLanguage('fr');
    expect(translateDataText('Parking is reserved for the fair in August.')).toBe('Parking is reserved for the fair in August.');
  });

  it('translates a status history entry sentence by sentence', () => {
    setLanguage('es');
    expect(translateDataParagraph('New user report received. Paid according to OpenStreetMap.'))
      .toBe('Nuevo aviso de un usuario. De pago según OpenStreetMap.');
    // An open value must not swallow the sentences after it, the caution least of all.
    setLanguage('ru');
    const caution = 'Free according to OpenStreetMap, but not independently verified — check signs on site.';
    expect(matchDataText(caution)).not.toBeNull();
    expect(translateDataParagraph(`Import run 12 from OpenStreetMap. ${caution}`))
      .toBe(`Загрузка данных 12 из OpenStreetMap. ${translateDataText(caution)}`);
    expect(translateDataParagraph(`Moderator decision: seen the sign ${caution}`)).toContain('Решение модератора');
    const disputed = 'Sources disagree about the fee — the status needs review. Check signs on site.';
    expect(translateDataParagraph(`New user report received. ${disputed} OpenStreetMap: free Ayuntamiento de Málaga: paid`))
      .toBe(`${translateDataText('New user report received.')} ${translateDataText(disputed)} OpenStreetMap: бесплатно Ayuntamiento de Málaga: платно`);
  });
});

describe('schedules, limits and access', () => {
  it('names days, holidays and closing times', () => {
    setLanguage('de');
    expect(translateSchedule(humanizeSchedule('Mo-Fr 09:00-20:00; Sa off; PH off'))).toBe('Mo–Fr 09:00–20:00; Sa geschlossen; Feiertage geschlossen');
    setLanguage('fr');
    expect(translateSchedule(humanizeSchedule('Tu,We 09:00-14:00'))).toBe('mar, mer 09:00–14:00');
  });

  it('tells Tuesday from March in Spanish and keeps quoted text', () => {
    setLanguage('es');
    expect(translateSchedule('Tue 09:00–14:00; Mar–Oct')).toBe('mar 09:00–14:00; marzo–oct');
    expect(translateMaxStay('limit stated as "2 h Sat"')).toContain('2 h Sat');
  });

  it('translates every form of a maximum stay', () => {
    const text = describeMaxStay({ minutes: 90, conditional: [{ minutes: 30, schedule: 'Mo-Fr 09:00-14:00' }], unparsed: 'a while' })!;
    setLanguage('ru');
    expect(translateMaxStay(text)).toBe('макс. 1,5 ч; макс. 30 мин (Пн–Пт 09:00–14:00); ограничение указано как «a while»');
  });

  it.each(LANGUAGES)('%s: who can park', (language) => {
    setLanguage(language);
    for (const access of ['customers', 'permit', 'residents', 'private', 'no'] as AccessLevel[]) {
      expect(matchDataText(describeAccess(access)!)).not.toBeNull();
    }
  });
});

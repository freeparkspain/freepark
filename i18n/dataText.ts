import { TextKey, getLanguage, t } from './index';

// ─── Sentences written by shared/ and the FreePark server ────────────────────
// The fee rules (shared/parking) explain themselves in English; the app and the
// server produce the same sentences. They are recognised here by their template
// and shown in the app's language. The rules themselves know nothing about
// languages, so a translation can never change what counts as free. A sentence
// that is not recognised is shown as it is (English), never guessed.
// __tests__/i18nDataText.test.ts runs the real rules and fails when a sentence
// is missing here.

const DATA_TEXTS: readonly TextKey[] = [
  'No source states the fee.',
  'Paid, except free: {schedule}',
  'Paid.',
  'Free, except paid: {schedule}',
  'Free.',
  'Free: {schedule}',
  'Paid: {schedule}',
  'Other times: not stated.',
  'The fee changes at certain times, but the exact schedule is not known.',
  'Permit holders only',
  'Residents only (permit)',
  'Private — not open to the public',
  'No parking allowed',
  'Sources disagree about this parking — not shown as free until reviewed.',
  'No source says whether this parking is free.',
  'Access is restricted ({access}).',
  'Opening hours "{value}" could not be interpreted.',
  'Opening hours depend on public holidays, which are not known for this date.',
  'Closed at {time} (opening hours: {hours}).',
  'Paid parking.',
  'The confirmation has expired — check signs on site.',
  'The fee depends on conditions that cannot be evaluated for this time.',
  'Paid at {time}; free from {until}.',
  'Paid at {time}.',
  'The fee later in your stay depends on conditions that cannot be evaluated.',
  'The fee after {time} is not known.',
  'A maximum stay applies but could not be interpreted.',
  'A parking disc (disco horario) is required.',
  'Maximum stay {duration}.',
  'Free until {time}.',
  'Free according to unverified data — check signs on site.',
  'Source data has not been refreshed recently — check signs on site.',
  '{count} recent user reports say this parking is {claim} (awaiting moderation).',
  'No data source currently describes this parking.',
  'No source states whether this parking is free — treat it as unknown.',
  '{names}: {claim}',
  'Sources disagree about the fee — the status needs review. Check signs on site.',
  'Free according to {names}; confirmed by {confirming}.',
  'Free according to {names}, but not independently verified — check signs on site.',
  'Free with conditions (time limit, parking disc or restricted access).',
  'Paid only at some times according to {names}.',
  'The exact schedule is not known — do not rely on it being free.',
  '{names} lists it as paid without a schedule.',
  'Paid according to {names}.',
  'OSM {tag}=donation (voluntary donation)',
  'OSM {tag}: the fee applies only at some times, but no schedule is mapped',
  'OSM {tag}: paid during these hours',
  'OSM {tag}: unrecognised value, ignored',
  'OSM {tag}: could not be parsed',
  'OSM {tag}: unsupported value "{value}"',
  'OSM {tag}: condition "{value}" cannot be evaluated',
  'OSM {tag}: "{value}" cannot be evaluated',
  'OSM street parking fee differs by side ({value})',
  'OSM parking:condition differs by side ({value})',
  'OSM parking:condition time interval could not be evaluated',
  'OSM charge=* is set (implies a fee)',
  'OSM street parking access: {access}',
  'OSM has no fee information for this parking',
  'Parking disc required (OSM)',
  'Thanks! Your report will be checked by a moderator before it changes anything.',
  'New user report received.',
  'Report approved.',
  'Report rejected.',
  'Moderator decision: {value}',
  'Import run {value} from {names}.',
  'Manual full re-resolution.',
  'Validity window elapsed.',
  'Not resolved yet.',
  'Too many requests — retry in {seconds} s.',
  'Too many reports — please try again later.',
  'Something went wrong.',
  'User report: free (signs checked on site)',
  'User report: paid (signs checked on site)',
  'User report: paid only at some times',
  'User report: access is restricted',
  'User report: this parking no longer exists',
  'Málaga open data: {count} public rotation (pay-per-time) spaces',
  'Málaga open data: rotation (pay-per-time) car park',
  'Málaga open data: {count} resident (permit) spaces',
  'Málaga open data: car park with resident (permit) spaces',
  '{count} public rotation (pay-per-time) spaces',
  'also offers rotation (pay-per-time) spaces',
  'Dataset text: "{value}"',
  'You already reported this parking in the last 24 hours.',
  'Moderator: {value}',
  // Also used by the screens themselves.
  'Customers only',
  'Too many requests — please wait a moment.',
];

const DAYS: readonly string[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS: readonly string[] = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

type ScheduleLanguage = 'ru' | 'es' | 'de' | 'fr';
const DAY_NAMES: Readonly<Record<ScheduleLanguage, readonly string[]>> = {
  ru: ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'],
  es: ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom'],
  de: ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'],
  fr: ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'],
};
const MONTH_NAMES: Readonly<Record<ScheduleLanguage, readonly string[]>> = {
  ru: ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'],
  // "marzo" in full: "mar" is Tuesday.
  es: ['ene', 'feb', 'marzo', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'],
  de: ['Jan', 'Feb', 'März', 'Apr', 'Mai', 'Juni', 'Juli', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'],
  fr: ['janv', 'févr', 'mars', 'avr', 'mai', 'juin', 'juil', 'août', 'sept', 'oct', 'nov', 'déc'],
};
const OSM_DAYS: readonly string[] = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

/** "Mon–Fri 20:00–09:00; public holidays closed" (humanizeSchedule) → translated. */
export function translateSchedule(text: string): string {
  const language = getLanguage();
  if (language === 'en') return text;
  return text
    .replace(/\bpublic holidays\b/g, () => t('public holidays'))
    .replace(/\bclosed\b/g, () => t('closed'))
    .replace(/\bopen\b/g, () => t('open'))
    .replace(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/g, (day) => DAY_NAMES[language][DAYS.indexOf(day)])
    .replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/g, (month) => MONTH_NAMES[language][MONTHS.indexOf(month)]);
}

/** Raw opening_hours ("Mo-Fr 09:00-20:00; PH off") → translated day names. */
function translateRawHours(text: string): string {
  return translateSchedule(text
    .replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su)\b/g, (day) => DAYS[OSM_DAYS.indexOf(day)])
    .replace(/\bPH\b/g, 'public holidays')
    .replace(/\boff\b/g, 'closed'));
}

/** "2 h", "1.5 h", "30 min". */
function translateDuration(text: string): string {
  const match = /^(\d+(?:\.\d+)?) (h|min)$/.exec(text);
  if (!match) return text;
  const value = getLanguage() === 'en' ? match[1] : match[1].replace('.', ',');
  return match[2] === 'h' ? t('{hours} h', { hours: value }) : t('{minutes} min', { minutes: value });
}

const CLAIMS: readonly TextKey[] = ['free', 'paid only at some times', 'paid', 'unknown'];
const ACCESS: Readonly<Record<string, TextKey>> = {
  customers: 'customers', permit: 'permit', residents: 'residents', private: 'private', no: 'no|access',
  public: 'public', unknown: 'unknown',
};
const isClaim = (value: string): value is 'free' | 'paid' | 'unknown' => (CLAIMS as readonly string[]).includes(value);

const PARAM_PATTERN: Readonly<Record<string, string>> = {
  claim: '(free|paid only at some times|paid|unknown)',
  count: '(\\d+)',
  time:  '(\\d{1,2}:\\d{2})',
  until: '(\\d{1,2}:\\d{2})',
};

const SOURCE_PARAMS: ReadonlySet<string> = new Set(['names', 'confirming']);

function translateParam(name: string, value: string): string {
  switch (name) {
    case 'schedule': return translateSchedule(value);
    case 'hours':    return translateRawHours(value);
    case 'duration': return translateDuration(value);
    case 'claim':    return isClaim(value) ? t(value) : value;
    case 'access':   return ACCESS[value] ? t(ACCESS[value]) : value;
    default:         return value;
  }
}

interface Matcher {
  key:    TextKey;
  regex:  RegExp;
  params: string[];
}

function compile(key: TextKey): Matcher {
  const params: string[] = [];
  const source = key
    .split(/(\{\w+\})/)
    .map((part) => {
      const name = /^\{(\w+)\}$/.exec(part)?.[1];
      if (!name) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      params.push(name);
      return PARAM_PATTERN[name] ?? '(.+?)';
    })
    .join('');
  return { key, regex: new RegExp(`^${source}$`), params };
}

// Built on first use: English phones never need them. Whole sentences first,
// then the most specific template (most fixed text), so "{names}: {claim}"
// cannot swallow "Paid: …".
let matchers: Matcher[] | null = null;
function allMatchers(): Matcher[] {
  if (!matchers) {
    const fixedLength = (key: string) => key.replace(/\{\w+\}/g, '').length;
    matchers = DATA_TEXTS.map(compile)
      .sort((a, b) => Number(a.params.length > 0) - Number(b.params.length > 0) || fixedLength(b.key) - fixedLength(a.key));
  }
  return matchers;
}

/** The sentence in the app's language, or null when it is not a known one. */
export function matchDataText(text: string): string | null {
  for (const { key, regex, params } of allMatchers()) {
    const match = regex.exec(text);
    if (!match) continue;
    // A source name never holds another "name: claim" or a second sentence.
    if (params.some((name, index) => SOURCE_PARAMS.has(name) && /: |\. /.test(match[index + 1]))) continue;
    const values: Record<string, string> = {};
    params.forEach((name, index) => { values[name] = translateParam(name, match[index + 1]); });
    return t(key, values);
  }
  return null;
}

export function translateDataText(text: string): string {
  if (getLanguage() === 'en') return text;
  return matchDataText(text) ?? text;
}

/** Several sentences in one string (status history of the server). */
export function translateDataParagraph(text: string): string {
  if (getLanguage() === 'en') return text;
  const pieces = text.split('. ').map((part, index, all) => (index < all.length - 1 ? `${part}.` : part));
  const translated: string[] = [];
  let start = 0;
  while (start < pieces.length) {
    // One text of the rules may hold several sentences: try the longest first,
    // but only as fixed text — "{value}" must not swallow the next sentence.
    let end = pieces.length;
    while (end > start + 1 && !FIXED_TEXTS.has(pieces.slice(start, end).join(' '))) end -= 1;
    const sentence = pieces.slice(start, end).join(' ');
    translated.push(matchDataText(sentence) ?? translateClaimList(sentence));
    start = end;
  }
  return translated.join(' ');
}

/** 'OpenStreetMap: free Ayuntamiento de Málaga: paid' — conflicts of a history entry. */
function translateClaimList(text: string): string {
  const CLAIM_PAIR = /([^:]+): (free|paid only at some times|paid|unknown)(?= |$)/g;
  return text.replace(CLAIM_PAIR, '') === '' ? text.replace(CLAIM_PAIR, (pair) => {
    const lead = /^ */.exec(pair)?.[0] ?? '';
    return lead + translateDataText(pair.slice(lead.length));
  }) : text;
}

const FIXED_TEXTS: ReadonlySet<string> = new Set(DATA_TEXTS.filter((key) => !key.includes('{')));

/** describeMaxStay(): 'max 2 h (Mon–Fri 09:00–14:00); limit stated as "x"'. */
export function translateMaxStay(text: string): string {
  if (getLanguage() === 'en') return text;
  // The source's own words in quotes stay as they are.
  const quoted = /^(.*?)(?:(; )?limit stated as "(.*)")?$/.exec(text);
  const limits = translateSchedule((quoted?.[1] ?? text)
    .replace(/\bmax (\d+(?:\.\d+)? (?:h|min))(?=$|;| \()/g, (_, duration: string) => `${t('max')} ${translateDuration(duration)}`));
  return quoted?.[3] === undefined ? limits : `${limits}${quoted[2] ?? ''}${t('limit stated as "{value}"', { value: quoted[3] })}`;
}

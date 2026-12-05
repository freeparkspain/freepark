import { LocalDateTime, addLocalMinutes } from './localTime';

// ─── OSM opening_hours — deliberately limited subset ──────────────────────────
// Fee and access rules in OSM are written in opening_hours syntax, e.g.
//   fee:conditional = no @ (Mo-Fr 20:00-09:00; Sa 14:00-24:00; Su,PH)
// Only the subset that can be evaluated with certainty is supported:
//   24/7 · month selectors (Jun-Sep) · weekday selectors (Mo-Fr,Su) · PH ·
//   time ranges incl. overnight (20:00-09:00) · off/closed/open modifiers ·
//   `;` normal rules (later overrides earlier for the days it selects) ·
//   `,` additional rules after a time range.
// Anything else (SH, week numbers, sunrise, comments, date ranges with days,
// `||` fallbacks) is reported as unparseable. Callers MUST treat an
// unparseable rule as "unknown" — never as free.

export interface TimeRange {
  /** Minutes from local midnight. */
  start: number;
  /** Exclusive end; may exceed 1440 for ranges that run past midnight. */
  end:   number;
}

export interface ScheduleRule {
  additional: boolean;
  /** 1–12, null = every month. */
  months:     number[] | null;
  /** 0 = Mo … 6 = Su, null = no weekday selector. */
  weekdays:   number[] | null;
  /** Rule selects public holidays (PH). */
  holidays:   boolean;
  /** null = the whole day. */
  times:      TimeRange[] | null;
  state:      'open' | 'closed';
}

export interface Schedule {
  raw:   string;
  rules: ScheduleRule[];
}

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

/** Return null when unknown — the evaluator then answers "uncertain" if it matters. */
export type HolidayResolver = (date: { year: number; month: number; day: number }) => boolean | null;

export const UNKNOWN_HOLIDAYS: HolidayResolver = () => null;

const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const MONTH_SELECTOR = /^((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)(?:-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec))?(?:,(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)(?:-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec))?)*)(?=\s|$)/;
const DAY_TOKEN = '(?:Mo|Tu|We|Th|Fr|Sa|Su)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?|PH';
const WEEKDAY_SELECTOR = new RegExp(`^((?:${DAY_TOKEN})(?:,(?:${DAY_TOKEN}))*)(?=\\s|$)`);
const TIME_TOKEN = '\\d{1,2}:\\d{2}-\\d{1,2}:\\d{2}';
const TIME_SELECTOR = new RegExp(`^(${TIME_TOKEN}(?:,${TIME_TOKEN})*)(?=\\s|$)`);
const STATE_SELECTOR = /^(off|closed|open)(?=\s|$)/;

function expandRange<T extends string>(token: string, names: readonly T[], wrap: boolean): number[] | null {
  const [from, to] = token.split('-') as [T, T | undefined];
  const start = names.indexOf(from);
  const end = to === undefined ? start : names.indexOf(to);
  if (start < 0 || end < 0) return null;
  const result: number[] = [];
  if (end >= start) {
    for (let index = start; index <= end; index += 1) result.push(index);
  } else if (wrap) {
    for (let index = start; index < names.length; index += 1) result.push(index);
    for (let index = 0; index <= end; index += 1) result.push(index);
  } else {
    return null;
  }
  return result;
}

function parseClock(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (minutes > 59 || hours > 24 || (hours === 24 && minutes !== 0)) return null;
  return hours * 60 + minutes;
}

function parseTimes(selector: string): TimeRange[] | null {
  const ranges: TimeRange[] = [];
  for (const token of selector.split(',')) {
    const [rawStart, rawEnd] = token.split('-');
    const start = parseClock(rawStart);
    const end = parseClock(rawEnd);
    if (start === null || end === null || start >= 1440) return null;
    // An end at or before the start runs past midnight (e.g. 20:00-09:00).
    ranges.push({ start, end: end <= start ? end + 1440 : end });
  }
  return ranges;
}

function parseRule(source: string, additional: boolean): ParseResult<ScheduleRule> {
  let rest = source.trim();
  if (rest.length === 0) return { ok: false, error: 'empty rule' };

  if (rest === '24/7') {
    return { ok: true, value: { additional, months: null, weekdays: null, holidays: false, times: null, state: 'open' } };
  }

  const rule: ScheduleRule = {
    additional, months: null, weekdays: null, holidays: false, times: null, state: 'open',
  };

  const monthMatch = MONTH_SELECTOR.exec(rest);
  if (monthMatch) {
    const months = new Set<number>();
    for (const token of monthMatch[1].split(',')) {
      const expanded = expandRange(token, MONTHS, true);
      if (!expanded) return { ok: false, error: `bad month selector "${token}"` };
      expanded.forEach((month) => months.add(month + 1));
    }
    rule.months = [...months].sort((a, b) => a - b);
    rest = rest.slice(monthMatch[0].length).trim();
  }

  const dayMatch = WEEKDAY_SELECTOR.exec(rest);
  if (dayMatch) {
    const days = new Set<number>();
    for (const token of dayMatch[1].split(',')) {
      if (token === 'PH') {
        rule.holidays = true;
        continue;
      }
      const expanded = expandRange(token, WEEKDAYS, true);
      if (!expanded) return { ok: false, error: `bad weekday selector "${token}"` };
      expanded.forEach((day) => days.add(day));
    }
    rule.weekdays = days.size > 0 ? [...days].sort((a, b) => a - b) : null;
    rest = rest.slice(dayMatch[0].length).trim();
  }

  const timeMatch = TIME_SELECTOR.exec(rest);
  if (timeMatch) {
    const times = parseTimes(timeMatch[1]);
    if (!times) return { ok: false, error: `bad time range "${timeMatch[1]}"` };
    rule.times = times;
    rest = rest.slice(timeMatch[0].length).trim();
  }

  const stateMatch = STATE_SELECTOR.exec(rest);
  if (stateMatch) {
    rule.state = stateMatch[1] === 'open' ? 'open' : 'closed';
    rest = rest.slice(stateMatch[0].length).trim();
  }

  if (rest.length > 0) return { ok: false, error: `unsupported syntax "${rest}"` };
  if (!monthMatch && !dayMatch && !timeMatch && !stateMatch) {
    return { ok: false, error: 'rule has no selector' };
  }
  return { ok: true, value: rule };
}

export function parseSchedule(raw: string): ParseResult<Schedule> {
  const text = raw.trim();
  if (text.length === 0) return { ok: false, error: 'empty schedule' };
  if (text.length > 500) return { ok: false, error: 'schedule too long' };
  if (/["|]/.test(text) || /\b(SH|week|sunrise|sunset|dawn|dusk|easter)\b/.test(text)) {
    return { ok: false, error: 'unsupported opening_hours feature' };
  }

  const rules: ScheduleRule[] = [];
  for (const normal of text.split(';')) {
    if (normal.trim().length === 0) continue;
    // `, ` after a time range starts an ADDITIONAL rule ("Mo-Fr 09:00-14:00, Sa 10:00-12:00").
    // (Sentinel split instead of a look-behind regex — not every RN engine has one.)
    const pieces = normal.replace(/(\d)\s*,\s*(?=[A-Z])/g, '$1\u0000').split('\u0000');
    for (let index = 0; index < pieces.length; index += 1) {
      const parsed = parseRule(pieces[index], index > 0);
      if (!parsed.ok) return parsed;
      rules.push(parsed.value);
    }
  }
  if (rules.length === 0) return { ok: false, error: 'empty schedule' };
  return { ok: true, value: { raw: text, rules } };
}

// ─── Evaluation ──────────────────────────────────────────────────────────────

function ruleSelectsDay(rule: ScheduleRule, local: LocalDateTime, isHoliday: boolean): boolean {
  if (rule.months && !rule.months.includes(local.month)) return false;
  if (rule.weekdays === null && !rule.holidays) return true;
  if (rule.weekdays?.includes(local.weekday)) return true;
  return rule.holidays && isHoliday;
}

function subtractRange(ranges: TimeRange[], cut: TimeRange): TimeRange[] {
  const result: TimeRange[] = [];
  for (const range of ranges) {
    if (cut.end <= range.start || cut.start >= range.end) {
      result.push(range);
      continue;
    }
    if (cut.start > range.start) result.push({ start: range.start, end: cut.start });
    if (cut.end < range.end) result.push({ start: cut.end, end: range.end });
  }
  return result;
}

/** Open intervals that START on the given local day (may run past midnight). */
function dayIntervals(schedule: Schedule, local: LocalDateTime, isHoliday: boolean): TimeRange[] {
  let current: TimeRange[] = [];
  for (const rule of schedule.rules) {
    if (!ruleSelectsDay(rule, local, isHoliday)) continue;
    if (!rule.additional) current = [];
    const ranges = rule.times ?? [{ start: 0, end: 1440 }];
    if (rule.state === 'open') {
      current = [...current, ...ranges];
    } else {
      for (const cut of ranges) current = subtractRange(current, cut);
    }
  }
  return current;
}

function activeWithHolidayFlags(
  schedule: Schedule,
  local: LocalDateTime,
  todayHoliday: boolean,
  yesterdayHoliday: boolean,
): boolean {
  const minute = local.minuteOfDay;
  if (dayIntervals(schedule, local, todayHoliday).some((r) => minute >= r.start && minute < r.end)) {
    return true;
  }
  const yesterday = addLocalMinutes({ ...local, minuteOfDay: 0 }, -1440);
  return dayIntervals(schedule, yesterday, yesterdayHoliday)
    .some((r) => r.end > 1440 && minute + 1440 >= r.start && minute + 1440 < r.end);
}

/**
 * Whether the schedule is "open" (its rule applies) at a local time.
 * Returns null when the answer depends on an unknown public-holiday status.
 */
export function isScheduleActive(
  schedule: Schedule,
  local: LocalDateTime,
  holidays: HolidayResolver = UNKNOWN_HOLIDAYS,
): boolean | null {
  const yesterday = addLocalMinutes({ ...local, minuteOfDay: 0 }, -1440);
  const today = holidays(local);
  const prev = holidays(yesterday);
  const usesHolidays = schedule.rules.some((rule) => rule.holidays);
  if (!usesHolidays) return activeWithHolidayFlags(schedule, local, false, false);

  const todayOptions = today === null ? [false, true] : [today];
  const prevOptions = prev === null ? [false, true] : [prev];
  const outcomes = new Set<boolean>();
  for (const t of todayOptions) {
    for (const p of prevOptions) outcomes.add(activeWithHolidayFlags(schedule, local, t, p));
  }
  return outcomes.size === 1 ? [...outcomes][0] : null;
}

/** Cache parsed schedules by raw text — the same rule strings repeat city-wide. */
const parseCache = new Map<string, ParseResult<Schedule>>();
const PARSE_CACHE_LIMIT = 2_000;

export function parseScheduleCached(raw: string): ParseResult<Schedule> {
  const cached = parseCache.get(raw);
  if (cached) return cached;
  const parsed = parseSchedule(raw);
  if (parseCache.size >= PARSE_CACHE_LIMIT) parseCache.clear();
  parseCache.set(raw, parsed);
  return parsed;
}

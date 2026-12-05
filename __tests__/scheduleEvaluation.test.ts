import { euDstActive, fallbackLocalDateTime, toLocalDateTime } from '../shared/parking/localTime';
import { isScheduleActive, parseSchedule, HolidayResolver } from '../shared/parking/schedule';
import { parseConditionalValue, parseDurationMinutes } from '../shared/parking/conditional';

const TZ = 'Europe/Madrid';
// Monday 2026-10-12 in Madrid is UTC+2 (CEST).
const local = (iso: string) => toLocalDateTime(Date.parse(iso), TZ);

function parse(raw: string) {
  const parsed = parseSchedule(raw);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

describe('local time in the parking time zone', () => {
  it('uses Madrid wall-clock time, not UTC', () => {
    const t = local('2026-10-12T18:30:00Z');
    expect(t).toMatchObject({ year: 2026, month: 10, day: 12, weekday: 0, minuteOfDay: 20 * 60 + 30 });
  });

  it('EU DST fallback agrees with Intl on both sides of the October change', () => {
    for (const iso of ['2026-10-25T00:30:00Z', '2026-10-25T01:30:00Z', '2026-01-15T12:00:00Z', '2026-07-01T12:00:00Z']) {
      expect(fallbackLocalDateTime(Date.parse(iso), TZ)).toEqual(local(iso));
    }
    expect(euDstActive(Date.parse('2026-10-25T00:59:00Z'))).toBe(true);
    expect(euDstActive(Date.parse('2026-10-25T01:00:00Z'))).toBe(false);
  });

  it('Canary Islands are one hour behind the peninsula', () => {
    const iso = '2026-07-01T12:00:00Z';
    expect(toLocalDateTime(Date.parse(iso), 'Atlantic/Canary').minuteOfDay).toBe(13 * 60);
    expect(local(iso).minuteOfDay).toBe(14 * 60);
  });
});

describe('opening_hours subset parser', () => {
  it('parses weekday, time and holiday selectors', () => {
    const schedule = parse('Mo-Fr 09:00-14:00,17:00-20:00; Sa 09:00-14:00; PH off');
    expect(schedule.rules).toHaveLength(3);
    expect(schedule.rules[0]).toMatchObject({ weekdays: [0, 1, 2, 3, 4], times: [{ start: 540, end: 840 }, { start: 1020, end: 1200 }] });
    expect(schedule.rules[2]).toMatchObject({ holidays: true, weekdays: null, state: 'closed' });
  });

  it('rejects syntax it cannot evaluate with certainty', () => {
    for (const raw of ['Mo-Fr sunrise-sunset', 'SH off', 'Mo-Fr 09:00-14:00 "except holidays"', 'week 1-26 Mo', 'Mo-Fr 25:00-26:00', 'whenever']) {
      expect(parseSchedule(raw).ok).toBe(false);
    }
  });

  it('wrapping weekday ranges and month selectors', () => {
    expect(parse('Fr-Mo 10:00-12:00').rules[0].weekdays).toEqual([0, 4, 5, 6]);
    expect(parse('Jul-Aug Mo-Su 10:00-22:00').rules[0].months).toEqual([7, 8]);
    expect(parse('Nov-Feb off').rules[0].months).toEqual([1, 2, 11, 12]);
  });
});

describe('schedule evaluation', () => {
  const weekdayDaytime = parse('Mo-Fr 09:00-20:00');

  it('matches inside and outside the range', () => {
    expect(isScheduleActive(weekdayDaytime, local('2026-10-12T08:00:00Z'))).toBe(true);   // Mo 10:00
    expect(isScheduleActive(weekdayDaytime, local('2026-10-12T19:00:00Z'))).toBe(false);  // Mo 21:00
    expect(isScheduleActive(weekdayDaytime, local('2026-10-17T10:00:00Z'))).toBe(false);  // Sa
  });

  it('handles ranges that run past midnight', () => {
    const nights = parse('Mo-Fr 20:00-09:00');
    expect(isScheduleActive(nights, local('2026-10-12T20:00:00Z'))).toBe(true);  // Mo 22:00
    expect(isScheduleActive(nights, local('2026-10-13T05:00:00Z'))).toBe(true);  // Tu 07:00 (spill from Mo)
    expect(isScheduleActive(nights, local('2026-10-13T10:00:00Z'))).toBe(false); // Tu 12:00
    // Saturday 07:00 — Friday night's range spills into Saturday morning.
    expect(isScheduleActive(nights, local('2026-10-17T05:00:00Z'))).toBe(true);
    // Sunday 07:00 — no Saturday rule, nothing spills.
    expect(isScheduleActive(nights, local('2026-10-18T05:00:00Z'))).toBe(false);
  });

  it('later rules override earlier ones for the days they select', () => {
    const schedule = parse('Mo-Sa 09:00-21:00; Sa 09:00-14:00');
    expect(isScheduleActive(schedule, local('2026-10-17T14:00:00Z'))).toBe(false); // Sa 16:00
    expect(isScheduleActive(schedule, local('2026-10-16T14:00:00Z'))).toBe(true);  // Fr 16:00
  });

  it('additional rules add instead of overriding', () => {
    const schedule = parse('Mo-Fr 09:00-14:00, Sa 10:00-12:00');
    expect(isScheduleActive(schedule, local('2026-10-17T09:00:00Z'))).toBe(true);  // Sa 11:00
    expect(isScheduleActive(schedule, local('2026-10-12T09:00:00Z'))).toBe(true);  // Mo 11:00
  });

  it('public holidays: unknown calendar → null only when it matters', () => {
    const schedule = parse('Mo-Fr 09:00-20:00; PH off');
    expect(isScheduleActive(schedule, local('2026-10-12T08:00:00Z'))).toBeNull();  // Mo 10:00 — holiday?
    expect(isScheduleActive(schedule, local('2026-10-12T20:00:00Z'))).toBe(false); // Mo 22:00 — closed either way
    const noHoliday: HolidayResolver = () => false;
    const holiday: HolidayResolver = () => true;
    expect(isScheduleActive(schedule, local('2026-10-12T08:00:00Z'), noHoliday)).toBe(true);
    expect(isScheduleActive(schedule, local('2026-10-12T08:00:00Z'), holiday)).toBe(false);
  });

  it('24/7 and off', () => {
    expect(isScheduleActive(parse('24/7'), local('2026-10-12T02:00:00Z'))).toBe(true);
    expect(isScheduleActive(parse('Mo-Su off'), local('2026-10-12T10:00:00Z'))).toBe(false);
  });
});

describe('conditional values and durations', () => {
  it('splits value @ (condition) pairs', () => {
    expect(parseConditionalValue('no @ (Mo-Fr 20:00-09:00; Sa,Su); yes @ Jul-Aug')).toEqual([
      { value: 'no', condition: 'Mo-Fr 20:00-09:00; Sa,Su' },
      { value: 'yes', condition: 'Jul-Aug' },
    ]);
    expect(parseConditionalValue('no Mo-Fr')).toBeNull();
    expect(parseConditionalValue('no @ (Mo-Fr')).toBeNull();
  });

  it('parses durations', () => {
    expect(parseDurationMinutes('2 hours')).toBe(120);
    expect(parseDurationMinutes('1,5 h')).toBe(90);
    expect(parseDurationMinutes('45 min')).toBe(45);
    expect(parseDurationMinutes('02:30')).toBe(150);
    expect(parseDurationMinutes('forever')).toBeNull();
  });
});

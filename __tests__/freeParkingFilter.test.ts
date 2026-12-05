import { classifyOsmTags } from '../shared/parking/osmClassifier';
import { Observation } from '../shared/parking/model';
import { resolveFeeStatus } from '../shared/parking/resolver';
import { evaluateAtArrival, matchesFeeFilter, FeeFilterOptions } from '../shared/parking/eligibility';

const NOW = Date.parse('2026-10-12T10:00:00Z'); // Monday 12:00 in Madrid
const TZ = 'Europe/Madrid';

function infoFor(tags: Record<string, string>, overrides: Partial<Observation> = {}) {
  const data = classifyOsmTags(tags, NOW);
  const observation: Observation = {
    sourceId: 'osm', sourceKind: 'osm', sourceName: 'OpenStreetMap', externalId: 'w1',
    url: null, license: 'ODbL-1.0', attribution: '© OpenStreetMap contributors',
    reliability: 0.6, data, observedAt: null,
    fetchedAt: new Date(NOW - 3_600_000).toISOString(), surveyedAt: data.surveyedAt,
    active: true, refreshTtlDays: 14, confirmTtlDays: 730, ...overrides,
  };
  return resolveFeeStatus([observation], [], { nowMs: NOW });
}

const at = (iso: string, minStayMinutes = 60) => ({ arrivalMs: Date.parse(iso), timeZone: TZ, minStayMinutes, nowMs: NOW });
const STRICT: FeeFilterOptions = { filter: 'free', includeUnverifiedFree: false };
const LENIENT: FeeFilterOptions = { filter: 'free', includeUnverifiedFree: true };

function freeFilter(tags: Record<string, string>, iso: string, options = STRICT, minStay = 60) {
  const info = infoFor(tags);
  const evaluation = evaluateAtArrival(info, at(iso, minStay));
  return { info, evaluation, matches: matchesFeeFilter(info, evaluation, options) };
}

describe('free-only filter', () => {
  it('excludes unknown fee', () => {
    const { evaluation, matches } = freeFilter({ amenity: 'parking' }, '2026-10-12T10:00:00Z', LENIENT);
    expect(evaluation.verdict).toBe('uncertain');
    expect(matches).toBe(false);
  });

  it('excludes paid', () => {
    expect(freeFilter({ fee: 'yes' }, '2026-10-12T10:00:00Z', LENIENT).matches).toBe(false);
  });

  it('excludes needs_review', () => {
    const info = infoFor({ fee: 'no', check_date: '2026-01-01' });
    const review = { ...info, status: 'needs_review' as const };
    const evaluation = evaluateAtArrival(review, at('2026-10-12T10:00:00Z'));
    expect(evaluation.verdict).toBe('review');
    expect(matchesFeeFilter(review, evaluation, LENIENT)).toBe(false);
  });

  it('strict mode excludes unverified OSM fee=no; opt-in includes it', () => {
    expect(freeFilter({ fee: 'no' }, '2026-10-12T10:00:00Z', STRICT).matches).toBe(false);
    expect(freeFilter({ fee: 'no' }, '2026-10-12T10:00:00Z', LENIENT).matches).toBe(true);
  });

  it('includes a verified free parking in strict mode', () => {
    const { evaluation, matches } = freeFilter({ fee: 'no', check_date: '2026-01-01' }, '2026-10-12T10:00:00Z');
    expect(evaluation).toMatchObject({ verdict: 'free', verified: true });
    expect(matches).toBe(true);
  });

  it('excludes restricted access even when free', () => {
    const { evaluation, matches } = freeFilter({ fee: 'no', access: 'customers', check_date: '2026-01-01' }, '2026-10-12T10:00:00Z', LENIENT);
    expect(evaluation.verdict).toBe('restricted');
    expect(matches).toBe(false);
  });

  it('excludes a parking that is closed at arrival', () => {
    const { evaluation, matches } = freeFilter({ fee: 'no', opening_hours: 'Mo-Fr 08:00-20:00' }, '2026-10-12T20:00:00Z', LENIENT);
    expect(evaluation.verdict).toBe('closed');
    expect(matches).toBe(false);
  });

  it('unparseable opening hours make the verdict uncertain', () => {
    expect(freeFilter({ fee: 'no', opening_hours: 'Mo-Fr sunrise-sunset' }, '2026-10-12T10:00:00Z', LENIENT).evaluation.verdict).toBe('uncertain');
  });
});

describe('conditional parking at the arrival time', () => {
  const nightsFree = { fee: 'yes', 'fee:conditional': 'no @ (Mo-Fr 20:00-09:00; Sa,Su)', check_date: '2026-03-01' };

  it('paid during the day, with the next free time', () => {
    const { evaluation, matches } = freeFilter(nightsFree, '2026-10-12T10:00:00Z'); // Mo 12:00
    expect(evaluation.verdict).toBe('paid');
    expect(new Date(evaluation.freeFromMs!).toISOString()).toBe('2026-10-12T18:00:00.000Z'); // 20:00 local
    expect(matches).toBe(false);
  });

  it('free at night for the requested stay', () => {
    const { evaluation, matches } = freeFilter(nightsFree, '2026-10-12T19:00:00Z'); // Mo 21:00
    expect(evaluation.verdict).toBe('free');
    expect(evaluation.verified).toBe(true);
    expect(new Date(evaluation.freeUntilMs!).toISOString()).toBe('2026-10-13T07:00:00.000Z'); // Tu 09:00 local
    expect(matches).toBe(true);
  });

  it('free on arrival but paid before the stay ends → free_limited, excluded', () => {
    const { evaluation, matches } = freeFilter(nightsFree, '2026-10-13T06:30:00Z', STRICT, 60); // Tu 08:30
    expect(evaluation.verdict).toBe('free_limited');
    expect(matches).toBe(false);
  });

  it('a short stay still fits the free window', () => {
    expect(freeFilter(nightsFree, '2026-10-13T06:30:00Z', STRICT, 20).evaluation.verdict).toBe('free');
  });

  it('a max stay shorter than the requested stay → free_limited', () => {
    const { evaluation } = freeFilter({ fee: 'no', maxstay: '30 minutes', check_date: '2026-03-01' }, '2026-10-12T10:00:00Z', LENIENT, 60);
    expect(evaluation.verdict).toBe('free_limited');
    expect(evaluation.maxStayMinutes).toBe(30);
  });

  it('a schedule that depends on public holidays is uncertain on weekdays', () => {
    const { evaluation } = freeFilter({ fee: 'yes', 'fee:conditional': 'no @ (Su,PH)', check_date: '2026-03-01' }, '2026-10-12T10:00:00Z', LENIENT);
    expect(evaluation.verdict).toBe('uncertain');
  });

  it('fee=interval never counts as free', () => {
    const { evaluation, matches } = freeFilter({ fee: 'interval' }, '2026-10-12T19:00:00Z', LENIENT);
    expect(evaluation.verdict).toBe('uncertain');
    expect(matches).toBe(false);
  });
});

describe('other filters', () => {
  it('conditional / paid / all', () => {
    const conditional = infoFor({ fee: 'yes', 'fee:conditional': 'no @ (Su)' });
    const paid = infoFor({ fee: 'yes' });
    const unknown = infoFor({});
    const evaluate = (info: typeof paid) => evaluateAtArrival(info, at('2026-10-12T10:00:00Z'));
    expect(matchesFeeFilter(conditional, evaluate(conditional), { filter: 'conditional', includeUnverifiedFree: false })).toBe(true);
    expect(matchesFeeFilter(paid, evaluate(paid), { filter: 'conditional', includeUnverifiedFree: false })).toBe(false);
    expect(matchesFeeFilter(paid, evaluate(paid), { filter: 'paid', includeUnverifiedFree: false })).toBe(true);
    expect(matchesFeeFilter(unknown, evaluate(unknown), { filter: 'all', includeUnverifiedFree: false })).toBe(true);
  });

  it('an expired confirmation is not treated as verified', () => {
    const info = infoFor({ fee: 'no', check_date: '2026-01-01' });
    const expired = { ...info, validUntil: new Date(NOW - 1000).toISOString() };
    const evaluation = evaluateAtArrival(expired, at('2026-10-12T10:00:00Z'));
    expect(evaluation.verified).toBe(false);
    expect(matchesFeeFilter(expired, evaluation, STRICT)).toBe(false);
  });
});

import { LocalDateTime, addLocalMinutes, formatLocalClock, toLocalDateTime } from './localTime';
import { FeeRule, MaxStayRule, ResolvedFeeInfo, isRestrictedAccess } from './model';
import { HolidayResolver, UNKNOWN_HOLIDAYS, isScheduleActive, parseScheduleCached } from './schedule';

// ─── "Can I park here for free when I arrive?" ───────────────────────────────
// Evaluates a resolved record at an arrival time in the parking's local zone.
// Anything the data cannot answer with certainty is `uncertain` — the free
// filter never promises a free spot on incomplete data.

export type ArrivalVerdict =
  /** Free from arrival for at least the requested stay. */
  | 'free'
  /** Free on arrival but only briefly (schedule change or max stay). */
  | 'free_limited'
  | 'paid'
  | 'uncertain'
  | 'restricted'
  | 'closed'
  | 'review';

export interface ArrivalEvaluation {
  verdict:        ArrivalVerdict;
  /** The free verdict is backed by a confirming, non-stale source. */
  verified:       boolean;
  /** Epoch ms when free parking ends (null = not within the look-ahead, or not free). */
  freeUntilMs:    number | null;
  /** Epoch ms when it becomes free (for paid-now records), within the look-ahead. */
  freeFromMs:     number | null;
  maxStayMinutes: number | null;
  reasons:        string[];
}

export interface EvaluationOptions {
  arrivalMs:       number;
  timeZone:        string;
  /** The stay the user needs; shorter free windows are `free_limited`. */
  minStayMinutes:  number;
  holidays?:       HolidayResolver;
  /** Current time (defaults to Date.now()) — used for staleness checks. */
  nowMs?:          number;
}

type FeeState = 'free' | 'paid' | 'unknown';

const STEP_MINUTES = 5;
const LOOKAHEAD_MINUTES = 24 * 60;

function feeStateAt(rule: FeeRule, local: LocalDateTime, holidays: HolidayResolver): FeeState {
  if (rule.unresolvedVariation) return 'unknown';
  let state: FeeState = rule.base;
  for (const override of rule.overrides) {
    const parsed = parseScheduleCached(override.schedule);
    if (!parsed.ok) return 'unknown';
    const active = isScheduleActive(parsed.value, local, holidays);
    if (active === null) return 'unknown';
    if (active) state = override.claim; // right-most matching condition wins
  }
  return state;
}

function maxStayAt(rule: MaxStayRule | null, local: LocalDateTime, holidays: HolidayResolver): number | null | 'unknown' {
  if (!rule) return null;
  if (rule.unparsed !== null) return 'unknown';
  let minutes = rule.minutes;
  for (const conditional of rule.conditional) {
    const parsed = parseScheduleCached(conditional.schedule);
    if (!parsed.ok) return 'unknown';
    const active = isScheduleActive(parsed.value, local, holidays);
    if (active === null) return 'unknown';
    if (active) minutes = conditional.minutes;
  }
  return minutes;
}

function localToEpoch(arrivalMs: number, arrivalLocal: LocalDateTime, local: LocalDateTime): number {
  const deltaMinutes =
    (Date.UTC(local.year, local.month - 1, local.day, 0, local.minuteOfDay)
      - Date.UTC(arrivalLocal.year, arrivalLocal.month - 1, arrivalLocal.day, 0, arrivalLocal.minuteOfDay)) / 60_000;
  return arrivalMs + deltaMinutes * 60_000;
}

export function evaluateAtArrival(info: ResolvedFeeInfo, options: EvaluationOptions): ArrivalEvaluation {
  const holidays = options.holidays ?? UNKNOWN_HOLIDAYS;
  const nowMs = options.nowMs ?? Date.now();
  const reasons: string[] = [];
  const result = (
    verdict: ArrivalVerdict,
    extra: Partial<Omit<ArrivalEvaluation, 'verdict' | 'reasons'>> = {},
  ): ArrivalEvaluation => ({
    verdict,
    verified: false,
    freeUntilMs: null,
    freeFromMs: null,
    maxStayMinutes: null,
    reasons,
    ...extra,
  });

  if (info.status === 'needs_review') {
    reasons.push('Sources disagree about this parking — not shown as free until reviewed.');
    return result('review');
  }
  if (info.status === 'unknown') {
    reasons.push('No source says whether this parking is free.');
    return result('uncertain');
  }
  if (isRestrictedAccess(info.access)) {
    reasons.push(`Access is restricted (${info.access}).`);
    return result('restricted');
  }

  const arrival = toLocalDateTime(options.arrivalMs, options.timeZone);

  if (info.openingHours) {
    const parsed = parseScheduleCached(info.openingHours);
    if (!parsed.ok) {
      reasons.push(`Opening hours "${info.openingHours}" could not be interpreted.`);
      return result('uncertain');
    }
    const open = isScheduleActive(parsed.value, arrival, holidays);
    if (open === null) {
      reasons.push('Opening hours depend on public holidays, which are not known for this date.');
      return result('uncertain');
    }
    if (!open) {
      reasons.push(`Closed at ${formatLocalClock(arrival)} (opening hours: ${info.openingHours}).`);
      return result('closed');
    }
  }

  if (info.status === 'paid') {
    reasons.push('Paid parking.');
    return result('paid');
  }

  const rule: FeeRule = info.feeRule ?? { base: 'unknown', overrides: [], unresolvedVariation: false };
  const stillValid = info.validUntil === null || Date.parse(info.validUntil) >= nowMs;
  const verified = info.verified && !info.stale && stillValid;
  if (info.verified && !verified) reasons.push('The confirmation has expired — check signs on site.');

  // Sample the fee state from arrival through the requested stay.
  const stateNow = feeStateAt(rule, arrival, holidays);
  if (stateNow === 'unknown') {
    reasons.push('The fee depends on conditions that cannot be evaluated for this time.');
    return result('uncertain');
  }
  if (stateNow === 'paid') {
    let freeFromMs: number | null = null;
    for (let minute = STEP_MINUTES; minute <= LOOKAHEAD_MINUTES; minute += STEP_MINUTES) {
      const local = addLocalMinutes(arrival, minute);
      const state = feeStateAt(rule, local, holidays);
      if (state === 'unknown') break;
      if (state === 'free') {
        freeFromMs = localToEpoch(options.arrivalMs, arrival, local);
        reasons.push(`Paid at ${formatLocalClock(arrival)}; free from ${formatLocalClock(local)}.`);
        break;
      }
    }
    if (freeFromMs === null) reasons.push(`Paid at ${formatLocalClock(arrival)}.`);
    return result('paid', { freeFromMs, verified });
  }

  let freeUntilMs: number | null = null;
  for (let minute = STEP_MINUTES; minute <= LOOKAHEAD_MINUTES; minute += STEP_MINUTES) {
    const local = addLocalMinutes(arrival, minute);
    const state = feeStateAt(rule, local, holidays);
    if (state === 'unknown') {
      if (minute <= options.minStayMinutes) {
        reasons.push('The fee later in your stay depends on conditions that cannot be evaluated.');
        return result('uncertain');
      }
      reasons.push(`The fee after ${formatLocalClock(local)} is not known.`);
      break;
    }
    if (state === 'paid') {
      freeUntilMs = localToEpoch(options.arrivalMs, arrival, local);
      break;
    }
  }

  const maxStay = maxStayAt(info.maxStay, arrival, holidays);
  if (maxStay === 'unknown') {
    reasons.push('A maximum stay applies but could not be interpreted.');
    return result('uncertain');
  }
  if (info.requiresDisc) reasons.push('A parking disc (disco horario) is required.');
  if (maxStay !== null) reasons.push(`Maximum stay ${maxStay >= 60 ? `${Math.round((maxStay / 60) * 10) / 10} h` : `${maxStay} min`}.`);

  const freeWindowMinutes = freeUntilMs === null ? Number.POSITIVE_INFINITY : (freeUntilMs - options.arrivalMs) / 60_000;
  if (freeUntilMs !== null) {
    reasons.push(`Free until ${formatLocalClock(toLocalDateTime(freeUntilMs, options.timeZone))}.`);
  }
  const limited = freeWindowMinutes < options.minStayMinutes || (maxStay !== null && maxStay < options.minStayMinutes);
  if (!verified && info.status !== 'confirmed_free') {
    reasons.push('Free according to unverified data — check signs on site.');
  }
  return result(limited ? 'free_limited' : 'free', {
    verified,
    freeUntilMs,
    maxStayMinutes: maxStay,
  });
}

// ─── Filter ──────────────────────────────────────────────────────────────────

export const FEE_FILTERS = ['all', 'free', 'conditional', 'paid'] as const;
export type FeeFilter = (typeof FEE_FILTERS)[number];

export interface FeeFilterOptions {
  filter:                FeeFilter;
  /** Also accept free verdicts backed only by unverified data (e.g. OSM fee=no). */
  includeUnverifiedFree: boolean;
}

/**
 * The single filter rule used by the map, the API and trip recommendations.
 * `free` accepts ONLY a free verdict for the arrival time — never unknown,
 * needs_review, restricted, closed or briefly-free records — and, unless the
 * user opts in, only verified ones.
 */
export function matchesFeeFilter(
  info: ResolvedFeeInfo,
  evaluation: ArrivalEvaluation,
  options: FeeFilterOptions,
): boolean {
  switch (options.filter) {
    case 'all':
      return true;
    case 'free':
      return evaluation.verdict === 'free' && (evaluation.verified || options.includeUnverifiedFree);
    case 'conditional':
      return info.status === 'conditional';
    case 'paid':
      return info.status === 'paid';
    default:
      return false;
  }
}

export function isFeeFilter(value: unknown): value is FeeFilter {
  return typeof value === 'string' && (FEE_FILTERS as readonly string[]).includes(value);
}

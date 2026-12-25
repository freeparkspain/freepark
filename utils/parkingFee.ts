import { timeZoneForPoint } from '../shared/cities';
import {
  ArrivalEvaluation,
  FeeFilterOptions,
  evaluateAtArrival,
  matchesFeeFilter,
} from '../shared/parking/eligibility';
import { AccessLevel, ResolvedFeeInfo } from '../shared/parking/model';
import { buildOsmObservation } from '../shared/parking/osmObservation';
import { resolveFeeStatus } from '../shared/parking/resolver';
import { t, tn } from '../i18n';
import { ParkingTone, toneForInfo, toneForStatus } from '../constants/feeTheme';
import { OsmParking } from '../types/parking';

// ─── Fee status of a parking on the map ───────────────────────────────────────
// Server parkings carry a resolved `fee`. Parkings read directly from OSM are
// resolved locally with the SAME shared resolver (OSM as the only, unverified
// source), so the app never shows a different rule than the API would.

const MINUTE_MS = 60_000;

interface CachedInfo {
  info:       ResolvedFeeInfo;
  computedAt: number;
}

const infoCache = new WeakMap<OsmParking, CachedInfo>();

function isOsmElementId(id: string): boolean {
  return /^[nwr]\d+$/.test(id);
}

/** The OSM element behind a parking, if any (for Overpass geometry lookups). */
export function osmElementIdOf(parking: OsmParking): string | null {
  if (parking.osmRef && isOsmElementId(parking.osmRef)) return parking.osmRef;
  return isOsmElementId(parking.id) ? parking.id : null;
}

export function parkingFeeInfo(parking: OsmParking, nowMs = Date.now()): ResolvedFeeInfo {
  if (parking.fee) return parking.fee;
  const cached = infoCache.get(parking);
  // Local resolution depends on data age; refresh at most once a minute.
  if (cached && nowMs - cached.computedAt < MINUTE_MS) return cached.info;
  const fetchedAt = new Date(parking.fetchedAt ?? nowMs).toISOString();
  const observation = buildOsmObservation({
    osmId: osmElementIdOf(parking) ?? parking.id,
    tags: parking.tags,
    fetchedAt,
    observedAt: null,
  }, nowMs);
  const info = resolveFeeStatus([observation], [], { nowMs });
  infoCache.set(parking, { info, computedAt: nowMs });
  return info;
}

export function parkingTone(parking: OsmParking, nowMs = Date.now()): ParkingTone {
  return toneForInfo(parkingFeeInfo(parking, nowMs));
}

export interface ParkingEvaluationOptions {
  arrivalMs:      number;
  minStayMinutes: number;
  nowMs?:         number;
}

export function evaluateParking(
  parking: OsmParking,
  options: ParkingEvaluationOptions,
): { info: ResolvedFeeInfo; evaluation: ArrivalEvaluation } {
  const nowMs = options.nowMs ?? Date.now();
  const info = parkingFeeInfo(parking, nowMs);
  const evaluation = evaluateAtArrival(info, {
    arrivalMs: options.arrivalMs,
    timeZone: timeZoneForPoint(parking.position),
    minStayMinutes: options.minStayMinutes,
    nowMs,
  });
  return { info, evaluation };
}

export function parkingMatchesFilter(
  parking: OsmParking,
  filter: FeeFilterOptions,
  options: ParkingEvaluationOptions,
): boolean {
  if (filter.filter === 'all') return true;
  const { info, evaluation } = evaluateParking(parking, options);
  // "Free for customers" resolves to `conditional`; it is not free at times.
  if (filter.filter === 'conditional' && info.access === 'customers') return false;
  return matchesFeeFilter(info, evaluation, filter);
}

/** "Checked 3 months ago" style freshness text. */
export function relativeAge(iso: string | null, nowMs = Date.now()): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const days = Math.floor((nowMs - ms) / 86_400_000);
  if (days < 1) return t('today');
  if (days < 2) return t('yesterday');
  if (days < 45) return tn('{count} days ago', days);
  const months = Math.round(days / 30);
  if (months < 18) return tn('{count} months ago', months);
  return tn('{count} years ago', Math.round(days / 365));
}

/** One line naming where the status comes from and how fresh it is. */
export function sourceLine(info: ResolvedFeeInfo, nowMs = Date.now()): string {
  // An out-of-date source is still where the data comes from (its age follows).
  const current = info.sources.filter((s) => !s.stale);
  const names = [...new Set((current.length > 0 ? current : info.sources).map((s) => s.sourceName))];
  const source = names.length > 0 ? names.join(' + ') : t('none|source');
  const verified = relativeAge(info.lastVerifiedAt, nowMs);
  const updated = relativeAge(info.lastUpdatedAt, nowMs);
  if (verified) return t('Source: {source} · verified {age}', { source, age: verified });
  if (updated) return t('Source: {source} · updated {age}', { source, age: updated });
  return t('Source: {source}', { source });
}

/**
 * Whether the user should be told to double-check signs on site. With the
 * arrival evaluation, a free verdict that is not (or no longer) backed by a
 * valid confirmation also needs a sign check.
 */
export function needsSignCheck(info: ResolvedFeeInfo, evaluation?: ArrivalEvaluation): boolean {
  if (!info.verified || info.stale || info.status === 'needs_review' || info.status === 'conditional') return true;
  if (!evaluation) return false;
  return (evaluation.verdict === 'free' || evaluation.verdict === 'free_limited') && !evaluation.verified;
}

/**
 * The record is confirmed free, but the confirmation no longer counts (stale
 * or expired) — show it like "not verified", never as verified free.
 */
export function confirmationExpired(info: ResolvedFeeInfo, evaluation: ArrivalEvaluation): boolean {
  return toneForStatus(info.status) === 'free' && !evaluation.verified;
}

function clockText(ms: number): string {
  const d = new Date(ms);
  return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
}

/**
 * Short verdict for "now" / the arrival time, e.g. "Free now, until 20:00".
 * A customer car park (supermarket, shopping centre) always says so first.
 */
export function verdictLine(evaluation: ArrivalEvaluation, access?: AccessLevel): string {
  if (access === 'customers') {
    if (evaluation.verdict === 'review') return t('Customers only · status disputed');
    if (evaluation.verdict === 'uncertain') return t('Customers only · fee not known');
    return t('Customers only');
  }
  switch (evaluation.verdict) {
    case 'free':
      return evaluation.freeUntilMs
        ? t('Free now, until {time}', { time: clockText(evaluation.freeUntilMs) }) : t('Free now');
    case 'free_limited':
      return evaluation.freeUntilMs
        ? t('Free only until {time}', { time: clockText(evaluation.freeUntilMs) }) : t('Free now, short stay only');
    case 'paid':
      return evaluation.freeFromMs
        ? t('Paid now · free from {time}', { time: clockText(evaluation.freeFromMs) }) : t('Paid now');
    case 'closed':     return t('Closed now');
    case 'restricted': return t('Not open to the public');
    case 'review':     return t('Status disputed');
    default:           return t('Fee not known');
  }
}

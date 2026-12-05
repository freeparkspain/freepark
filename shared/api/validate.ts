import { isValidGeoPoint } from '../geo';
import {
  isAccessLevel,
  isFeeStatus,
  isParkingKind,
  FeeRule,
  MaxStayRule,
  ResolvedFeeInfo,
  SOURCE_KINDS,
  SourceSummary,
} from '../parking/model';
import { isFeeFilter } from '../parking/eligibility';
import {
  API_VERSION,
  ArrivalEvaluationDto,
  LatLngDto,
  ParkingDetailResponse,
  ParkingDto,
  ParkingListResponse,
  RouteRelationDto,
  StatusHistoryEntryDto,
} from './contract';

// ─── Runtime validation of API responses ──────────────────────────────────────
// The app treats every byte from the network as untrusted. Invalid items are
// dropped individually; an invalid envelope rejects the whole response.

type Obj = Record<string, unknown>;

const isObj = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isStr = (value: unknown): value is string => typeof value === 'string';
const isNullableStr = (value: unknown): value is string | null => value === null || isStr(value);
const isNum = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isNullableNum = (value: unknown): value is number | null => value === null || isNum(value);
const isBool = (value: unknown): value is boolean => typeof value === 'boolean';
const isStrArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(isStr);

const MAX_GEOMETRY_POINTS = 10_000;

function isPointArray(value: unknown): value is LatLngDto[] | null {
  return value === null || (Array.isArray(value) && value.length <= MAX_GEOMETRY_POINTS && value.every(isValidGeoPoint));
}

function isFeeRule(value: unknown): value is FeeRule {
  return isObj(value)
    && (value.base === 'free' || value.base === 'paid' || value.base === 'unknown')
    && Array.isArray(value.overrides)
    && value.overrides.every((o) => isObj(o) && (o.claim === 'free' || o.claim === 'paid') && isStr(o.schedule))
    && isBool(value.unresolvedVariation);
}

function isMaxStay(value: unknown): value is MaxStayRule {
  return isObj(value)
    && isNullableNum(value.minutes)
    && Array.isArray(value.conditional)
    && value.conditional.every((c) => isObj(c) && isNum(c.minutes) && isStr(c.schedule))
    && isNullableStr(value.unparsed);
}

function isSourceSummary(value: unknown): value is SourceSummary {
  return isObj(value)
    && isStr(value.sourceId)
    && isStr(value.sourceKind) && (SOURCE_KINDS as readonly string[]).includes(value.sourceKind)
    && isStr(value.sourceName)
    && isStr(value.externalId)
    && isNullableStr(value.url)
    && isNullableStr(value.license)
    && isNullableStr(value.attribution)
    && (value.claim === 'free' || value.claim === 'paid' || value.claim === 'conditional' || value.claim === 'unknown')
    && isNullableStr(value.observedAt)
    && isStr(value.fetchedAt)
    && isNullableStr(value.surveyedAt)
    && isBool(value.stale)
    && isStrArray(value.evidence);
}

export function isResolvedFeeInfo(value: unknown): value is ResolvedFeeInfo {
  return isObj(value)
    && isFeeStatus(value.status)
    && isNum(value.confidence) && value.confidence >= 0 && value.confidence <= 1
    && isBool(value.verified)
    && (value.feeRule === null || isFeeRule(value.feeRule))
    && (value.maxStay === null || isMaxStay(value.maxStay))
    && isAccessLevel(value.access)
    && isNullableStr(value.openingHours)
    && isBool(value.requiresDisc)
    && isNullableNum(value.capacity)
    && isNullableStr(value.priceText)
    && isStrArray(value.reasons)
    && isStrArray(value.conflicts)
    && isNullableStr(value.lastVerifiedAt)
    && isNullableStr(value.lastUpdatedAt)
    && isNullableStr(value.validUntil)
    && isBool(value.stale)
    && Array.isArray(value.sources) && value.sources.every(isSourceSummary);
}

const VERDICTS = ['free', 'free_limited', 'paid', 'uncertain', 'restricted', 'closed', 'review'];

function isEvaluation(value: unknown): value is ArrivalEvaluationDto {
  return isObj(value)
    && isStr(value.verdict) && VERDICTS.includes(value.verdict)
    && isBool(value.verified)
    && isNullableNum(value.freeUntilMs)
    && isNullableNum(value.freeFromMs)
    && isNullableNum(value.maxStayMinutes)
    && isStrArray(value.reasons)
    && isStr(value.arrivalTime)
    && isBool(value.matchesFilter);
}

function isRouteRelation(value: unknown): value is RouteRelationDto {
  return isObj(value)
    && isNum(value.alongRouteMeters)
    && isNum(value.offsetMeters)
    && isNum(value.driveSeconds)
    && (value.driveSecondsKind === 'routed' || value.driveSecondsKind === 'estimated')
    && isNullableNum(value.detourSeconds)
    && isNullableNum(value.walkMetersToDestination);
}

export function isParkingDto(value: unknown): value is ParkingDto {
  if (!isObj(value)) return false;
  const geometry = value.geometry;
  const entrance = value.entrance;
  const occupancy = value.occupancy;
  return isStr(value.id) && value.id.length > 0 && value.id.length <= 80
    && isStr(value.cityId)
    && isNullableStr(value.osmRef)
    && isNullableStr(value.name)
    && isParkingKind(value.kind)
    && isNullableStr(value.address)
    && isValidGeoPoint(value.position)
    && (entrance === null || (isObj(entrance) && isValidGeoPoint(entrance.position) && isStr(entrance.source)))
    && isObj(geometry) && isPointArray(geometry.polygon) && isPointArray(geometry.polyline)
    && (value.streetSides === null || (isStr(value.streetSides) && /^(both|left|right)(,(left|right))?$/.test(value.streetSides)))
    && isResolvedFeeInfo(value.fee)
    && isObj(occupancy) && occupancy.realtime === false && isStr(occupancy.note)
    && (value.evaluation === null || isEvaluation(value.evaluation))
    && isNullableNum(value.distanceMeters)
    && (value.route === null || isRouteRelation(value.route))
    && isStrArray(value.why);
}

export interface ValidatedList {
  response: ParkingListResponse;
  dropped:  number;
}

export function parseParkingListResponse(json: unknown): ValidatedList | null {
  if (!isObj(json) || json.apiVersion !== API_VERSION || !Array.isArray(json.items)) return null;
  if (!isStr(json.generatedAt) || !isStr(json.arrivalTime) || !isFeeFilter(json.filter)
      || !isBool(json.includeUnverifiedFree) || !isNum(json.count) || !isBool(json.truncated)
      || !isStrArray(json.attribution)) {
    return null;
  }
  const items = json.items.filter(isParkingDto);
  return {
    response: {
      apiVersion: API_VERSION,
      generatedAt: json.generatedAt,
      arrivalTime: json.arrivalTime,
      filter: json.filter,
      includeUnverifiedFree: json.includeUnverifiedFree,
      count: items.length,
      truncated: json.truncated,
      items,
      attribution: json.attribution,
    },
    dropped: json.items.length - items.length,
  };
}

function isHistoryEntry(value: unknown): value is StatusHistoryEntryDto {
  return isObj(value)
    && isStr(value.changedAt)
    && isNullableStr(value.oldStatus)
    && isStr(value.newStatus)
    && isNullableNum(value.oldConfidence)
    && isNum(value.newConfidence)
    && isStr(value.reason)
    && isStr(value.actor);
}

export function parseParkingDetailResponse(json: unknown): ParkingDetailResponse | null {
  if (!isObj(json) || json.apiVersion !== API_VERSION || !isParkingDto(json.parking)
      || !Array.isArray(json.history) || !isStrArray(json.attribution)) {
    return null;
  }
  return {
    apiVersion: API_VERSION,
    parking: json.parking,
    history: json.history.filter(isHistoryEntry),
    attribution: json.attribution,
  };
}

import { findCity, timeZoneForPoint } from '../../../shared/cities';
import { GeoPoint, isValidGeoPoint } from '../../../shared/geo';
import { ArrivalEvaluationDto, ParkingDto } from '../../../shared/api/contract';
import { FeeFilterOptions, evaluateAtArrival, matchesFeeFilter } from '../../../shared/parking/eligibility';
import { ParkingKind, ResolvedFeeInfo, isParkingKind } from '../../../shared/parking/model';
import { fromJson } from '../db/db';
import { ParkingRow } from './parkingQueries';

export const OCCUPANCY_NOTE =
  'No real-time occupancy data: this shows where parking exists, not whether a space is free right now.';

export function unknownFeeInfo(): ResolvedFeeInfo {
  return {
    status: 'unknown', confidence: 0, verified: false, feeRule: null, maxStay: null,
    access: 'unknown', openingHours: null, requiresDisc: false, capacity: null, priceText: null,
    reasons: ['Not resolved yet.'], conflicts: [], lastVerifiedAt: null, lastUpdatedAt: null,
    validUntil: null, stale: true, sources: [],
  };
}

const MAX_OUTPUT_POINTS = 2_000;

function ringToPoints(coordinates: unknown): GeoPoint[] | null {
  if (!Array.isArray(coordinates)) return null;
  const points: GeoPoint[] = [];
  for (const pair of coordinates.slice(0, MAX_OUTPUT_POINTS)) {
    if (!Array.isArray(pair)) return null;
    const point = { latitude: pair[1], longitude: pair[0] };
    if (!isValidGeoPoint(point)) return null;
    points.push(point);
  }
  return points;
}

function parseGeometry(raw: string): { polygon: GeoPoint[] | null; polyline: GeoPoint[] | null } {
  try {
    const geometry = JSON.parse(raw) as { type?: string; coordinates?: unknown };
    if (geometry.type === 'Polygon' && Array.isArray(geometry.coordinates)) {
      const ring = ringToPoints(geometry.coordinates[0]);
      return { polygon: ring && ring.length >= 4 ? ring : null, polyline: null };
    }
    if (geometry.type === 'LineString') {
      const line = ringToPoints(geometry.coordinates);
      return { polygon: null, polyline: line && line.length >= 2 ? line : null };
    }
  } catch {
    /* fall through */
  }
  return { polygon: null, polyline: null };
}

export function rowToDto(row: ParkingRow): ParkingDto {
  const fee = row.fee_info ? fromJson<ResolvedFeeInfo>(row.fee_info) : unknownFeeInfo();
  const kind: ParkingKind = isParkingKind(row.kind) ? row.kind : 'unknown';
  const entrance = row.entrance_lat !== null && row.entrance_lon !== null
    ? { position: { latitude: Number(row.entrance_lat), longitude: Number(row.entrance_lon) }, source: row.entrance_source ?? 'unknown' }
    : null;
  return {
    id: row.id,
    cityId: row.city_id,
    osmRef: row.osm_ref,
    name: row.name,
    kind,
    address: row.address,
    position: { latitude: Number(row.lat), longitude: Number(row.lon) },
    entrance,
    geometry: parseGeometry(row.geometry),
    streetSides: kind === 'street' && row.street_sides && /^(both|left|right)(,(left|right))?$/.test(row.street_sides)
      ? row.street_sides
      : null,
    fee,
    occupancy: { realtime: false, note: OCCUPANCY_NOTE },
    evaluation: null,
    distanceMeters: row.distance_m === null || row.distance_m === undefined ? null : Math.round(Number(row.distance_m)),
    route: null,
    why: [],
  };
}

export function timeZoneOf(dto: ParkingDto): string {
  return findCity(dto.cityId)?.timeZone ?? timeZoneForPoint(dto.position);
}

/** Attach the arrival-time evaluation and return whether the filter accepts it. */
export function evaluateDto(
  dto: ParkingDto,
  arrivalMs: number,
  filter: FeeFilterOptions,
  minStayMinutes: number,
  nowMs: number,
): boolean {
  const evaluation = evaluateAtArrival(dto.fee, { arrivalMs, timeZone: timeZoneOf(dto), minStayMinutes, nowMs });
  const matches = matchesFeeFilter(dto.fee, evaluation, filter);
  const withMeta: ArrivalEvaluationDto = {
    ...evaluation,
    arrivalTime: new Date(arrivalMs).toISOString(),
    matchesFilter: matches,
  };
  dto.evaluation = withMeta;
  return matches;
}

export function attributionFor(items: ParkingDto[]): string[] {
  const set = new Set<string>();
  for (const item of items) {
    for (const source of item.fee.sources) {
      if (source.attribution) set.add(source.license ? `${source.attribution} (${source.license})` : source.attribution);
    }
  }
  return [...set];
}

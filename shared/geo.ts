// ─── Shared geodesy helpers ───────────────────────────────────────────────────
// Dependency-free so the mobile client (Metro) and the API server (Node) run the
// exact same math. Distances are in metres, coordinates in WGS84 degrees.

export interface GeoPoint {
  latitude:  number;
  longitude: number;
}

const EARTH_RADIUS_M = 6_371_000;
const toRad = (degrees: number): number => (degrees * Math.PI) / 180;

export function isValidGeoPoint(value: unknown): value is GeoPoint {
  if (typeof value !== 'object' || value === null) return false;
  const { latitude, longitude } = value as Partial<GeoPoint>;
  return typeof latitude === 'number' && Number.isFinite(latitude)
    && latitude >= -90 && latitude <= 90
    && typeof longitude === 'number' && Number.isFinite(longitude)
    && longitude >= -180 && longitude <= 180;
}

/** Great-circle distance (haversine). */
export function distanceMeters(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface PathProjection {
  /** Distance travelled along the path to the closest point. */
  alongMeters:  number;
  /** Perpendicular distance from the point to the path. */
  offsetMeters: number;
  /** The closest point on the path. */
  snapped:      GeoPoint;
}

/** Cumulative along-path distances; result[i] is the distance to vertex i. */
export function cumulativePathDistances(path: readonly GeoPoint[]): number[] {
  const result = new Array<number>(path.length);
  let total = 0;
  for (let index = 0; index < path.length; index += 1) {
    if (index > 0) total += distanceMeters(path[index - 1], path[index]);
    result[index] = total;
  }
  return result;
}

/**
 * Project a point onto a polyline using a local equirectangular plane per
 * segment — accurate to well under a metre at city scale, and cheap enough to
 * run for hundreds of candidates on a phone.
 */
export function projectOntoPath(
  point: GeoPoint,
  path: readonly GeoPoint[],
  cumulative: readonly number[] = cumulativePathDistances(path),
): PathProjection | null {
  if (path.length === 0) return null;
  if (path.length === 1) {
    return { alongMeters: 0, offsetMeters: distanceMeters(point, path[0]), snapped: path[0] };
  }

  let best: PathProjection | null = null;
  for (let index = 0; index < path.length - 1; index += 1) {
    const a = path[index];
    const b = path[index + 1];
    const cosLat = Math.cos(toRad((a.latitude + b.latitude) / 2));
    const ax = 0;
    const ay = 0;
    const bx = toRad(b.longitude - a.longitude) * cosLat * EARTH_RADIUS_M;
    const by = toRad(b.latitude - a.latitude) * EARTH_RADIUS_M;
    const px = toRad(point.longitude - a.longitude) * cosLat * EARTH_RADIUS_M;
    const py = toRad(point.latitude - a.latitude) * EARTH_RADIUS_M;
    const segmentLengthSq = (bx - ax) ** 2 + (by - ay) ** 2;
    const t = segmentLengthSq === 0
      ? 0
      : Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / segmentLengthSq));
    const snapped: GeoPoint = {
      latitude:  a.latitude + (b.latitude - a.latitude) * t,
      longitude: a.longitude + (b.longitude - a.longitude) * t,
    };
    const offsetMeters = distanceMeters(point, snapped);
    if (!best || offsetMeters < best.offsetMeters) {
      const segmentMeters = cumulative[index + 1] - cumulative[index];
      best = { alongMeters: cumulative[index] + segmentMeters * t, offsetMeters, snapped };
    }
  }
  return best;
}

export interface GeoBBox {
  south: number;
  west:  number;
  north: number;
  east:  number;
}

export function bboxAround(center: GeoPoint, radiusMeters: number): GeoBBox {
  const dLat = (radiusMeters / EARTH_RADIUS_M) * (180 / Math.PI);
  const dLon = dLat / Math.max(0.01, Math.cos(toRad(center.latitude)));
  return {
    south: center.latitude - dLat,
    north: center.latitude + dLat,
    west:  center.longitude - dLon,
    east:  center.longitude + dLon,
  };
}

export function bboxContainsPoint(bbox: GeoBBox, point: GeoPoint): boolean {
  return point.latitude >= bbox.south && point.latitude <= bbox.north
    && point.longitude >= bbox.west && point.longitude <= bbox.east;
}

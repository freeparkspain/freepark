import { LatLng } from '../types/parking';
import { simplifyCoords } from './geo';

// ─── Cached parking-zone geometry simplification ──────────────────────────────
// Simplifying an OSM ring (Ramer–Douglas–Peucker) on every React render is
// wasteful — the same geometry always produces the same result. We cache by the
// ORIGINAL coordinate-array reference, which is stable per parking until its
// geometry is re-fetched (the session cache only ever swaps the array when new
// geometry arrives). A WeakMap lets entries be garbage-collected automatically
// once a parking object drops out of the cache.
//
// Scope: this module is used ONLY for parking-zone rendering. The tolerance is
// fixed (medium-LOD), so a single cached result per input array is correct.

const simplifiedCache = new WeakMap<LatLng[], LatLng[]>();
const EARTH_RADIUS_METERS = 6_371_000;
const STREET_OFFSET_METERS = 4.2;
const COORDINATE_EPSILON_METERS = 0.05;

export type ParkingRenderSide = 'left' | 'right' | 'center';

export interface ParkingRenderLine {
  side: ParkingRenderSide;
  coordinates: LatLng[];
}

export interface ParkingRenderGeometry {
  polygon: LatLng[] | null;
  lines: ParkingRenderLine[];
}

interface XY {
  x: number;
  y: number;
}

const isFiniteCoordinate = (point: LatLng): boolean =>
  Number.isFinite(point.latitude) && Number.isFinite(point.longitude) &&
  Math.abs(point.latitude) <= 90 && Math.abs(point.longitude) <= 180;

const coordinateDistanceMeters = (a: LatLng, b: LatLng): number => {
  const latitudeScale = Math.PI * EARTH_RADIUS_METERS / 180;
  const meanLatitude = ((a.latitude + b.latitude) / 2) * Math.PI / 180;
  const dx = (b.longitude - a.longitude) * latitudeScale * Math.cos(meanLatitude);
  const dy = (b.latitude - a.latitude) * latitudeScale;
  return Math.hypot(dx, dy);
};

function projectionFor(path: LatLng[]) {
  const origin = path[0];
  const meanLatitude = path.reduce((sum, point) => sum + point.latitude, 0) / path.length;
  const cosLatitude = Math.max(1e-6, Math.cos(meanLatitude * Math.PI / 180));
  return {
    toXY: (point: LatLng): XY => ({
      x: (point.longitude - origin.longitude) * Math.PI / 180 * EARTH_RADIUS_METERS * cosLatitude,
      y: (point.latitude - origin.latitude) * Math.PI / 180 * EARTH_RADIUS_METERS,
    }),
    toCoordinate: (point: XY): LatLng => ({
      latitude: origin.latitude + point.y / EARTH_RADIUS_METERS * 180 / Math.PI,
      longitude: origin.longitude + point.x / (EARTH_RADIUS_METERS * cosLatitude) * 180 / Math.PI,
    }),
  };
}

function cleanPath(path: LatLng[]): LatLng[] {
  const cleaned: LatLng[] = [];
  for (const point of path) {
    if (!isFiniteCoordinate(point)) return [];
    if (
      cleaned.length === 0 ||
      coordinateDistanceMeters(cleaned[cleaned.length - 1], point) >= COORDINATE_EPSILON_METERS
    ) cleaned.push(point);
  }
  return cleaned;
}

export function expandStreetParkingSides(tags: Record<string, string>): Array<'left' | 'right'> {
  const sides = (tags.__parking_sides ?? '').split(',').map(side => side.trim());
  if (sides.includes('both')) return ['left', 'right'];
  const result: Array<'left' | 'right'> = [];
  if (sides.includes('left')) result.push('left');
  if (sides.includes('right')) result.push('right');
  return result;
}

/** Offset an OSM way to its visual left/right in a local metre projection. */
export function offsetPolylineMeters(path: LatLng[], signedMeters: number): LatLng[] {
  const cleaned = cleanPath(path);
  if (cleaned.length < 2 || !Number.isFinite(signedMeters)) return [];

  const closed = cleaned.length > 2 &&
    coordinateDistanceMeters(cleaned[0], cleaned[cleaned.length - 1]) < 0.5;
  const source = closed ? cleaned.slice(0, -1) : cleaned;
  if (source.length < 2) return [];

  const projection = projectionFor(source);
  const points = source.map(projection.toXY);
  const segmentCount = closed ? points.length : points.length - 1;
  const normals: XY[] = [];
  for (let index = 0; index < segmentCount; index += 1) {
    const nextIndex = (index + 1) % points.length;
    const dx = points[nextIndex].x - points[index].x;
    const dy = points[nextIndex].y - points[index].y;
    const length = Math.hypot(dx, dy);
    if (length < 1e-6) return [];
    normals.push({ x: -dy / length, y: dx / length });
  }

  const offsetPoints = points.map((point, index) => {
    const previousNormal = closed
      ? normals[(index - 1 + normals.length) % normals.length]
      : normals[Math.max(0, index - 1)];
    const nextNormal = closed
      ? normals[index % normals.length]
      : normals[Math.min(normals.length - 1, index)];
    const sumX = previousNormal.x + nextNormal.x;
    const sumY = previousNormal.y + nextNormal.y;
    const sumLength = Math.hypot(sumX, sumY);
    const miter = sumLength > 1e-6
      ? { x: sumX / sumLength, y: sumY / sumLength }
      : nextNormal;
    const denominator = Math.abs(miter.x * nextNormal.x + miter.y * nextNormal.y);
    const rawScale = denominator > 0.25 ? signedMeters / denominator : signedMeters;
    const maxScale = Math.abs(signedMeters) * 2;
    const scale = Math.max(-maxScale, Math.min(maxScale, rawScale));
    return projection.toCoordinate({ x: point.x + miter.x * scale, y: point.y + miter.y * scale });
  });

  if (closed) offsetPoints.push({ ...offsetPoints[0] });
  return offsetPoints;
}

export function buildStreetParkingPaths(
  centerline: LatLng[],
  tags: Record<string, string>,
  offsetMeters = STREET_OFFSET_METERS,
): ParkingRenderLine[] {
  const sides = expandStreetParkingSides(tags);
  if (sides.length === 0) {
    const cleaned = cleanPath(centerline);
    return cleaned.length >= 2 ? [{ side: 'center', coordinates: cleaned }] : [];
  }
  return sides.flatMap(side => {
    const coordinates = offsetPolylineMeters(
      centerline,
      side === 'left' ? offsetMeters : -offsetMeters,
    );
    return coordinates.length >= 2 ? [{ side, coordinates }] : [];
  });
}

function polygonMetrics(ring: LatLng[]): { area: number; perimeter: number } | null {
  const cleaned = cleanPath(ring);
  if (cleaned.length < 4 || coordinateDistanceMeters(cleaned[0], cleaned[cleaned.length - 1]) > 0.75) {
    return null;
  }
  const source = cleaned.slice(0, -1);
  if (source.length < 3) return null;
  const projection = projectionFor(source);
  const points = source.map(projection.toXY);
  let twiceArea = 0;
  let perimeter = 0;
  for (let index = 0; index < points.length; index += 1) {
    const next = points[(index + 1) % points.length];
    twiceArea += points[index].x * next.y - next.x * points[index].y;
    perimeter += Math.hypot(next.x - points[index].x, next.y - points[index].y);
  }
  const area = Math.abs(twiceArea) / 2;
  return area >= 3 && perimeter > 0 ? { area, perimeter } : null;
}

/** One rendering contract for unselected and selected parking geometry. */
export function parkingRenderGeometry(
  tags: Record<string, string>,
  polygon: LatLng[] | null,
  polyline: LatLng[] | null,
): ParkingRenderGeometry {
  if (tags.__parking_geometry === 'street') {
    const centerline = polyline ?? polygon;
    return {
      polygon: null,
      lines: centerline ? buildStreetParkingPaths(centerline, tags) : [],
    };
  }

  if (polygon) {
    const metrics = polygonMetrics(polygon);
    if (!metrics) return { polygon: null, lines: [] };
    return { polygon, lines: [] };
  }

  const cleaned = polyline ? cleanPath(polyline) : [];
  return {
    polygon: null,
    lines: cleaned.length >= 2 ? [{ side: 'center', coordinates: cleaned }] : [],
  };
}

/** Closed highway ways with side-parking tags are still street centerlines. */
export function normalizeGeometryForParkingTags(
  tags: Record<string, string>,
  polygon: LatLng[] | null,
  polyline: LatLng[] | null,
): { polygon: LatLng[] | null; polyline: LatLng[] | null } {
  if (tags.__parking_geometry !== 'street') return { polygon, polyline };
  return { polygon: null, polyline: polyline ?? polygon };
}

/**
 * Simplified copy of a parking-zone ring/line for MEDIUM-zoom rendering.
 *
 * - Never mutates the input (RDP returns a new array; the original is untouched).
 * - Caches by input reference, so it runs at most once per geometry.
 * - `minPoints` guards validity: a closed polygon ring needs ≥ 4 points
 *   (3 unique + the closing point); an open polyline needs ≥ 2. If
 *   simplification would drop below that, we fall back to the ORIGINAL geometry
 *   rather than emit an invalid shape.
 */
export const simplifiedZoneGeometry = (
  coords: LatLng[],
  toleranceMeters: number,
  minPoints: number,
): LatLng[] => {
  const cached = simplifiedCache.get(coords);
  if (cached) return cached;

  let result = coords;
  if (coords.length > minPoints) {
    const simplified = simplifyCoords(coords, toleranceMeters);
    // Fall back to the original if RDP collapsed the shape below a valid count.
    result = simplified.length >= minPoints ? simplified : coords;
  }
  simplifiedCache.set(coords, result);
  return result;
};

/**
 * Simplify an already-built render geometry (polygon ring / offset street
 * lines) for MEDIUM-zoom rendering.
 *
 * MUST be applied AFTER `parkingRenderGeometry`, never before — simplifying
 * the raw OSM centerline first and THEN offsetting it (the previous order)
 * fed a coarsened path into `offsetPolylineMeters`'s miter-join math. Collapsing
 * a rounded street corner down to just its two endpoints turns a gentle curve
 * into a single sharp vertex that never existed in the real geometry, and the
 * miter join at a sharp vertex can push the offset point up to 2× the intended
 * distance in the wrong direction — the "zone geometry breaks when you zoom
 * out" artifact (clean at high LOD/full-res, spiky/self-crossing at medium
 * LOD/simplified). Simplifying the already-offset line instead only ever
 * DROPS points that were already correctly offset, so it can never introduce a
 * position that wasn't a real point on the true parallel line.
 */
export function simplifyRenderGeometry(
  geometry: ParkingRenderGeometry,
  toleranceMeters: number,
): ParkingRenderGeometry {
  return {
    polygon: geometry.polygon
      ? simplifiedZoneGeometry(geometry.polygon, toleranceMeters, 4)
      : null,
    lines: geometry.lines.map(line => ({
      side: line.side,
      coordinates: simplifiedZoneGeometry(line.coordinates, toleranceMeters, 2),
    })),
  };
}

// ─── "Lines" display: every parking as ONE simple line ────────────────────────
// Street parking already is a line (along the kerb). A parking AREA becomes the
// line along its length through its middle: for long narrow bays (most Málaga
// street parking) the averaged centre of both long sides — it follows bends
// and curves; for other shapes the long axis of the minimum-area bounding
// rectangle. A line that would leave the shape (L-shaped lots…) is replaced by
// the next candidate, finally the longest edge — never a stripe across a road
// or a building. Cached per ring.

const centerLineCache = new WeakMap<LatLng[], LatLng[] | null>();
/** Each end of the line stops this fraction of the length short of the edge. */
const CENTER_LINE_END_INSET = 0.08;
/** Shorter than this, a car park is a dot, not a line. */
const MIN_CENTER_LINE_METERS = 4;
/** Long and narrow (length ≥ this × width): follow the strip, bends included. */
const STRIP_LENGTH_TO_WIDTH = 2.5;
/** A drawn line must lie at least this much inside its parking. */
const MIN_INSIDE_SHARE = 0.85;
/** Strip ends split the outline into two long sides of similar length. */
const STRIP_SIDES_BALANCE = 0.6;

function convexHull(points: XY[]): XY[] {
  const sorted = [...points].sort((a, b) => (a.x - b.x) || (a.y - b.y));
  if (sorted.length < 3) return sorted;
  const cross = (o: XY, a: XY, b: XY) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: XY[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: XY[] = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

interface AxisFrame {
  ux: number; uy: number;
  minU: number; maxU: number; minV: number; maxV: number;
}

/** Minimum-area bounding rectangle (rotating calipers over the convex hull). */
function boundingFrame(points: XY[]): AxisFrame | null {
  const hull = convexHull(points);
  if (hull.length < 3) return null;
  let best: (AxisFrame & { area: number }) | null = null;
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < 1e-9) continue;
    const ux = (b.x - a.x) / length;
    const uy = (b.y - a.y) / length;
    let minU = Infinity; let maxU = -Infinity; let minV = Infinity; let maxV = -Infinity;
    for (const p of hull) {
      const u = p.x * ux + p.y * uy;
      const v = -p.x * uy + p.y * ux;
      minU = Math.min(minU, u); maxU = Math.max(maxU, u);
      minV = Math.min(minV, v); maxV = Math.max(maxV, v);
    }
    const area = (maxU - minU) * (maxV - minV);
    if (!best || area < best.area) best = { area, ux, uy, minU, maxU, minV, maxV };
  }
  if (!best) return null;
  // Normalise so u is always the LONG axis.
  if (best.maxV - best.minV > best.maxU - best.minU) {
    return {
      ux: -best.uy, uy: best.ux,
      minU: best.minV, maxU: best.maxV, minV: -best.maxU, maxV: -best.minU,
    };
  }
  return best;
}

function pointInRing(point: XY, ring: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i];
    const b = ring[j];
    if ((a.y > point.y) !== (b.y > point.y)
      && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function polylineLength(line: XY[]): number {
  let total = 0;
  for (let i = 1; i < line.length; i += 1) total += Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y);
  return total;
}

/** `count` points evenly spaced by arc length along `line` (first and last kept). */
function resample(line: XY[], count: number): XY[] {
  const total = polylineLength(line);
  if (total <= 0 || line.length < 2) return Array.from({ length: count }, () => line[0]);
  const out: XY[] = [];
  let segment = 1;
  let walked = 0;
  for (let k = 0; k < count; k += 1) {
    const target = (total * k) / (count - 1);
    while (segment < line.length - 1
      && walked + Math.hypot(line[segment].x - line[segment - 1].x, line[segment].y - line[segment - 1].y) < target) {
      walked += Math.hypot(line[segment].x - line[segment - 1].x, line[segment].y - line[segment - 1].y);
      segment += 1;
    }
    const a = line[segment - 1];
    const b = line[segment];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const t = length > 0 ? Math.min(1, Math.max(0, (target - walked) / length)) : 0;
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return out;
}

/** Share of points along `line` that lie inside the ring. */
function insideShare(line: XY[], ring: XY[]): number {
  const samples = resample(line, 21);
  return samples.filter((point) => pointInRing(point, ring)).length / samples.length;
}

/**
 * The end of a strip at the low (or high) end of the long axis: the midpoint
 * of its short end edge, inserted into the ring (or the extreme vertex for a
 * pointed end). Returns the ring and the end point object.
 */
function withEndPoint(ring: XY[], axis: (p: XY) => number, low: boolean, width: number): { ring: XY[]; end: XY } {
  const n = ring.length;
  let i = 0;
  for (let k = 1; k < n; k += 1) {
    if (low ? axis(ring[k]) < axis(ring[i]) : axis(ring[k]) > axis(ring[i])) i = k;
  }
  const prev = (i - 1 + n) % n;
  const next = (i + 1) % n;
  const ui = axis(ring[i]);
  const j = Math.abs(axis(ring[prev]) - ui) <= Math.abs(axis(ring[next]) - ui) ? prev : next;
  if (Math.abs(axis(ring[j]) - ui) > width * 0.75) return { ring, end: ring[i] };
  const mid = { x: (ring[i].x + ring[j].x) / 2, y: (ring[i].y + ring[j].y) / 2 };
  const insertAt = j === next ? i + 1 : i;
  return { ring: [...ring.slice(0, insertAt), mid, ...ring.slice(insertAt)], end: mid };
}

/**
 * The two short END edges of a strip-like shape (a street bay, also bent or
 * curved): short edges (≈ the strip's width) whose midpoints are far apart and
 * split the outline into two similar halves (the two long sides). Their
 * midpoints are inserted into the ring. Null when the shape has no such ends.
 */
function stripEnds(points: XY[]): { ring: XY[]; a: XY; b: XY } | null {
  const n = points.length;
  let twiceArea = 0;
  const lengths: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const p = points[i];
    const q = points[(i + 1) % n];
    twiceArea += p.x * q.y - q.x * p.y;
    lengths.push(Math.hypot(q.x - p.x, q.y - p.y));
  }
  const perimeter = lengths.reduce((sum, l) => sum + l, 0);
  if (perimeter <= 0) return null;
  const widthEstimate = Math.abs(twiceArea) / perimeter; // ≈ strip width
  const shortLimit = 1.6 * widthEstimate + 0.5;
  const cumulative: number[] = [];
  let walked = 0;
  for (let i = 0; i < n; i += 1) { cumulative.push(walked + lengths[i] / 2); walked += lengths[i]; }
  const mid = (i: number): XY => {
    const p = points[i];
    const q = points[(i + 1) % n];
    return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
  };
  const shortEdges = lengths.map((l, i) => (l <= shortLimit ? i : -1)).filter((i) => i >= 0);
  let best: { i: number; j: number; distance: number } | null = null;
  for (let x = 0; x < shortEdges.length; x += 1) {
    for (let y = x + 1; y < shortEdges.length; y += 1) {
      const i = shortEdges[x];
      const j = shortEdges[y];
      const along = cumulative[j] - cumulative[i];
      const other = perimeter - along;
      if (Math.min(along, other) / Math.max(along, other) < STRIP_SIDES_BALANCE) continue;
      const a = mid(i);
      const b = mid(j);
      const distance = Math.hypot(b.x - a.x, b.y - a.y);
      if (!best || distance > best.distance) best = { i, j, distance };
    }
  }
  if (!best) return null;
  const a = mid(best.i);
  const b = mid(best.j);
  // Insert the later midpoint first so the earlier index stays valid.
  const ring = [...points];
  ring.splice(best.j + 1, 0, b);
  ring.splice(best.i + 1, 0, a);
  return { ring, a, b };
}

/**
 * Centre line of a long, narrow shape (street-side bays, also bent or curved):
 * walk both long sides from one short end to the other and average them, so
 * the line follows the strip instead of cutting across a bend.
 */
function stripCenterLine(points: XY[], frame: AxisFrame): XY[] | null {
  let ring: XY[];
  let startPoint: XY;
  let endPoint: XY;
  const ends = stripEnds(points);
  if (ends) {
    ({ ring, a: startPoint, b: endPoint } = ends);
  } else {
    const axis = (p: XY) => p.x * frame.ux + p.y * frame.uy;
    const width = frame.maxV - frame.minV;
    const low = withEndPoint(points, axis, true, width);
    const high = withEndPoint(low.ring, axis, false, width);
    ring = high.ring;
    startPoint = low.end;
    endPoint = high.end;
  }
  const ia = ring.indexOf(startPoint);
  const ib = ring.indexOf(endPoint);
  if (ia < 0 || ib < 0 || ia === ib) return null;
  const n = ring.length;
  const forward: XY[] = [];
  for (let k = ia; ; k = (k + 1) % n) { forward.push(ring[k]); if (k === ib) break; }
  const backward: XY[] = [];
  for (let k = ia; ; k = (k - 1 + n) % n) { backward.push(ring[k]); if (k === ib) break; }
  const length = (polylineLength(forward) + polylineLength(backward)) / 2;
  const count = Math.max(4, Math.min(40, Math.round(length / 4)));
  const f = resample(forward, count);
  const r = resample(backward, count);
  return f.map((p, k) => ({ x: (p.x + r[k].x) / 2, y: (p.y + r[k].y) / 2 }));
}

/** Straight line along the long axis through the middle, a little short of the ends. */
function axisLine(frame: AxisFrame): XY[] {
  const fromUV = (u: number, v: number): XY => ({ x: u * frame.ux - v * frame.uy, y: u * frame.uy + v * frame.ux });
  const inset = (frame.maxU - frame.minU) * CENTER_LINE_END_INSET;
  const midV = (frame.minV + frame.maxV) / 2;
  return [fromUV(frame.minU + inset, midV), fromUV(frame.maxU - inset, midV)];
}

/** The longest edge of the outline — always part of the shape. */
function longestEdge(points: XY[]): XY[] {
  let best: XY[] = [points[0], points[1]];
  let bestLength = -1;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length > bestLength) { bestLength = length; best = [a, b]; }
  }
  return best;
}

function computeCenterLine(ring: LatLng[]): LatLng[] | null {
  const cleaned = cleanPath(ring);
  if (cleaned.length < 3) return null;
  const closed = coordinateDistanceMeters(cleaned[0], cleaned[cleaned.length - 1]) < 0.75;
  const source = closed ? cleaned.slice(0, -1) : cleaned;
  if (source.length < 3) return null;
  const projection = projectionFor(source);
  const points = source.map(projection.toXY);
  const frame = boundingFrame(points);
  if (!frame) return null;
  const length = frame.maxU - frame.minU;
  const width = frame.maxV - frame.minV;
  if (length < MIN_CENTER_LINE_METERS) return null;

  // A line must stay on the parking: try the natural line for the shape, keep
  // the first that lies (almost) entirely inside it.
  const candidates: XY[][] = [];
  const strip = length >= STRIP_LENGTH_TO_WIDTH * width ? stripCenterLine(points, frame) : null;
  if (strip) candidates.push(strip);
  candidates.push(axisLine(frame));
  if (!strip) {
    const skeleton = stripCenterLine(points, frame);
    if (skeleton) candidates.push(skeleton);
  }
  const chosen = candidates.find((line) => insideShare(line, points) >= MIN_INSIDE_SHARE) ?? longestEdge(points);
  const line = cleanPath(chosen.map(projection.toCoordinate));
  return line.length >= 2 ? line : null;
}

/** The line along a car park's length (null when too small to be a line). */
export function polygonCenterLine(ring: LatLng[]): LatLng[] | null {
  const cached = centerLineCache.get(ring);
  if (cached !== undefined) return cached;
  const line = computeCenterLine(ring);
  centerLineCache.set(ring, line);
  return line;
}

/** Same parking, drawn only as lines: an area becomes its centre line. */
export function asLineGeometry(geometry: ParkingRenderGeometry): ParkingRenderGeometry {
  if (!geometry.polygon) return geometry;
  const line = polygonCenterLine(geometry.polygon);
  return { polygon: null, lines: line ? [{ side: 'center', coordinates: line }] : [] };
}

import { GeoPoint } from '../geo';

// ─── Overpass element parsing (shared by the app and the API importer) ───────
// Runtime-safe: every field of an Overpass element is untrusted input.
//   node      → lat/lon; no geometry
//   way       → `geometry[]`; closed ring → polygon, open → polyline
//   relation  → largest stitched outer ring of a multipolygon

export interface ParsedOsmElement {
  /** 'n123' | 'w123' | 'r123' */
  osmId:     string;
  type:      'node' | 'way' | 'relation';
  position:  GeoPoint;
  polygon:   GeoPoint[] | null;
  polyline:  GeoPoint[] | null;
  tags:      Record<string, string>;
  /** Last edit time from `out meta` (ISO), when present. */
  timestamp: string | null;
  version:   number | null;
}

export function isOverpassEnvelope(json: unknown): json is { elements: unknown[] } {
  return typeof json === 'object' && json !== null
    && Array.isArray((json as { elements?: unknown }).elements);
}

/**
 * Overpass answers HTTP 200 even when a query ran out of memory or time: the
 * `remark` says so and `elements` is empty or cut short. Such an answer must
 * never be read as "there is no parking here". Returns the remark, else null.
 */
export function overpassRuntimeError(json: unknown): string | null {
  if (typeof json !== 'object' || json === null) return null;
  const remark = (json as { remark?: unknown }).remark;
  return typeof remark === 'string' && /error|timed out|out of memory/i.test(remark) ? remark : null;
}

export function parseTags(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}

const STREET_PARKING_VALUES = new Set([
  'yes', 'lane', 'street_side', 'on_kerb', 'half_on_kerb', 'shoulder',
]);

/**
 * Street parking is mapped on the road way (`parking:left=lane`, …). Collapse
 * the per-side tags into the facility-style keys the rest of the app reads,
 * but only where every parked side agrees — a disagreement stays per-side and
 * is handled explicitly by the fee classifier.
 */
export function normaliseStreetParkingTags(raw: Record<string, string>): Record<string, string> {
  if (!raw.highway) return raw;
  const sides = (['both', 'left', 'right'] as const)
    .filter((side) => STREET_PARKING_VALUES.has(raw[`parking:${side}`]));
  if (sides.length === 0) return raw;

  const tags: Record<string, string> = {
    ...raw,
    __parking_sides: sides.join(','),
    __parking_geometry: 'street',
  };
  const values = sides.map((side) => raw[`parking:${side}`]).filter(Boolean);
  if (values.length > 0) tags.parking = values.every((value) => value === values[0])
    ? values[0]
    : 'street';

  for (const field of ['fee', 'access', 'maxstay'] as const) {
    const sideValues = sides.map((side) => raw[`parking:${side}:${field}`]).filter(Boolean);
    if (sideValues.length === sides.length && sideValues.every((value) => value === sideValues[0])) {
      tags[field] = sideValues[0];
    }
  }
  return tags;
}

export function parseOsmCoordinate(value: unknown): GeoPoint | null {
  if (!value || typeof value !== 'object') return null;
  const point = value as { lat?: unknown; lon?: unknown };
  const { lat, lon } = point;
  if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) return null;
  if (typeof lon !== 'number' || !Number.isFinite(lon) || lon < -180 || lon > 180) return null;
  return { latitude: lat, longitude: lon };
}

export function osmGeoToCoords(geo: unknown): GeoPoint[] {
  if (!Array.isArray(geo)) return [];
  return geo.map(parseOsmCoordinate).filter((point): point is GeoPoint => point !== null);
}

/** Closed ring: first and last vertex coincide (with tolerance). */
export function isClosedRing(coords: GeoPoint[]): boolean {
  if (coords.length < 2) return false;
  return sameCoordinate(coords[0], coords[coords.length - 1]);
}

export function sameCoordinate(a: GeoPoint, b: GeoPoint): boolean {
  return Math.abs(a.latitude - b.latitude) < 1e-7 &&
         Math.abs(a.longitude - b.longitude) < 1e-7;
}

export function computeCenter(coords: GeoPoint[]): GeoPoint {
  if (!coords.length) return { latitude: 0, longitude: 0 };
  const n = coords.length;
  return coords.reduce(
    (acc, c) => ({
      latitude:  acc.latitude  + c.latitude  / n,
      longitude: acc.longitude + c.longitude / n,
    }),
    { latitude: 0, longitude: 0 },
  );
}

function approximateRingArea(coords: GeoPoint[]): number {
  let twiceArea = 0;
  for (let index = 0; index < coords.length - 1; index += 1) {
    twiceArea += coords[index].longitude * coords[index + 1].latitude -
      coords[index + 1].longitude * coords[index].latitude;
  }
  return Math.abs(twiceArea) / 2;
}

interface OverpassMember {
  type?:     unknown;
  role?:     unknown;
  geometry?: unknown;
}

/** Stitch split OSM relation members and return the largest valid outer ring. */
export function relationOuterRing(members: unknown): GeoPoint[] {
  if (!Array.isArray(members)) return [];
  const fragments = members
    .filter((member): member is OverpassMember => !!member && typeof member === 'object'
      && (member as OverpassMember).type === 'way' && (member as OverpassMember).role === 'outer')
    .map((member) => osmGeoToCoords(member.geometry ?? []))
    .filter((fragment) => fragment.length >= 2);
  const rings: GeoPoint[][] = [];

  while (fragments.length > 0) {
    let chain = fragments.shift()!;
    let joined = true;
    while (!isClosedRing(chain) && joined) {
      joined = false;
      const start = chain[0];
      const end = chain[chain.length - 1];
      for (let index = 0; index < fragments.length; index += 1) {
        const fragment = fragments[index];
        const fragmentStart = fragment[0];
        const fragmentEnd = fragment[fragment.length - 1];
        if (sameCoordinate(end, fragmentStart)) {
          chain = [...chain, ...fragment.slice(1)];
        } else if (sameCoordinate(end, fragmentEnd)) {
          chain = [...chain, ...fragment.slice().reverse().slice(1)];
        } else if (sameCoordinate(start, fragmentEnd)) {
          chain = [...fragment.slice(0, -1), ...chain];
        } else if (sameCoordinate(start, fragmentStart)) {
          chain = [...fragment.slice().reverse().slice(0, -1), ...chain];
        } else {
          continue;
        }
        fragments.splice(index, 1);
        joined = true;
        break;
      }
    }
    if (chain.length >= 4 && isClosedRing(chain)) rings.push(chain);
  }

  return rings.sort((a, b) => approximateRingArea(b) - approximateRingArea(a))[0] ?? [];
}

function parseOsmNumericId(rawId: unknown): string | null {
  if (typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId > 0) return String(rawId);
  if (typeof rawId === 'string' && /^\d+$/.test(rawId) && rawId !== '0') return rawId;
  return null;
}

/** Parse one Overpass element. Restricted-access objects are NOT dropped here. */
export function parseOsmElement(el: unknown): ParsedOsmElement | null {
  if (typeof el !== 'object' || el === null || Array.isArray(el)) return null;
  const element = el as Record<string, unknown>;
  const numericId = parseOsmNumericId(element.id);
  if (numericId === null) return null;
  const tags = normaliseStreetParkingTags(parseTags(element.tags));
  const timestamp = typeof element.timestamp === 'string' && Number.isFinite(Date.parse(element.timestamp))
    ? new Date(Date.parse(element.timestamp)).toISOString()
    : null;
  const version = typeof element.version === 'number' && Number.isSafeInteger(element.version)
    ? element.version
    : null;

  if (element.type === 'node') {
    const position = parseOsmCoordinate({ lat: element.lat, lon: element.lon });
    if (!position) return null;
    return { osmId: `n${numericId}`, type: 'node', position, polygon: null, polyline: null, tags, timestamp, version };
  }

  if (element.type === 'way') {
    const coords = osmGeoToCoords(element.geometry ?? []);
    const center = element.center ? parseOsmCoordinate(element.center) : null;
    if (element.center && !center) return null;
    if (!center && coords.length === 0) return null;
    const position = center ?? computeCenter(coords);
    const closed = isClosedRing(coords);
    return {
      osmId: `w${numericId}`,
      type: 'way',
      position,
      polygon:  closed && coords.length >= 3 ? coords : null,
      polyline: !closed && coords.length >= 2 ? coords : null,
      tags,
      timestamp,
      version,
    };
  }

  if (element.type === 'relation') {
    const coords = relationOuterRing(element.members);
    const center = element.center ? parseOsmCoordinate(element.center) : null;
    if (element.center && !center) return null;
    if (!center && coords.length === 0) return null;
    return {
      osmId: `r${numericId}`,
      type: 'relation',
      position: center ?? computeCenter(coords),
      polygon: coords.length >= 4 ? coords : null,
      polyline: null,
      tags,
      timestamp,
      version,
    };
  }

  return null;
}

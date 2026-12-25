import { BBox, LatLng, OsmParking } from '../../types/parking';
import { isResolvedFeeInfo } from '../../shared/api/validate';
import { ParsedOsmElement } from '../../shared/osm/elements';
import { isParkingEntrance, standaloneGarageEntrances } from '../../shared/osm/entrances';

// 3: earlier versions could store "area loaded, no parkings" for areas whose
// request had failed on the server, and dropped customer car parks.
export const PARKING_CACHE_VERSION = 3 as const;
export const PARKING_CACHE_TTL_MS = 24 * 60 * 60 * 1_000;
/**
 * Live (server / Overpass) parkings kept in the in-memory session cache.
 * Parkings from the bundled OSM snapshot do NOT count against this cap — they
 * can always be re-merged from the bundle (Málaga: ~4 900). Sized above a whole
 * city view at the widest fetch zoom, so a normal session never evicts; when it
 * does, the parkings FARTHEST from the current view go first
 * (planMemoryEviction). ~6 000 light objects (~7 vertices each on average) is
 * a few MB of JS heap.
 */
export const MAX_MEMORY_PARKINGS = 6_000;
/**
 * Live parkings written to AsyncStorage (bundled ones are never persisted —
 * they ship with the app). Nearest to the last view first; MAX_CACHE_JSON_CHARS
 * still bounds the size (far zone shapes are stripped first).
 */
export const MAX_PERSISTED_PARKINGS = 3_000;
export const MAX_COVERAGE_RECTS = 64;
export const MAX_CACHE_JSON_CHARS = 2_000_000;

const MAX_GEOMETRY_POINTS = 10_000;

function isGarageDoor(parking: OsmParking): boolean {
  return parking.dataSource !== 'backend' && isParkingEntrance(parking.tags);
}

function asOsmElement(parking: OsmParking): ParsedOsmElement {
  const osmId = parking.osmRef ?? parking.id;
  return {
    osmId,
    type: osmId.startsWith('n') ? 'node' : osmId.startsWith('r') ? 'relation' : 'way',
    position: parking.position,
    polygon: parking.polygon,
    polyline: parking.polyline,
    tags: parking.tags,
    timestamp: null,
    version: null,
  };
}

/**
 * Cached garage doors that must go. Each response only knows its own area, so a
 * door loaded alone can later turn out to belong to a garage (or to another
 * door) loaded with the next area: one garage would show as two pins.
 * `loaded` = a complete OpenStreetMap response; a door inside its area that it
 * does not contain was judged there (represented, private or deleted). Pure.
 */
export function redundantGarageDoorIds(
  cached: Iterable<OsmParking>,
  loaded: { area: BBox; ids: ReadonlySet<string> } | null = null,
): string[] {
  const doors: OsmParking[] = [];
  const others: OsmParking[] = [];
  for (const parking of cached) (isGarageDoor(parking) ? doors : others).push(parking);
  if (doors.length === 0) return [];
  const judgedAway = (door: OsmParking) => !!loaded && !loaded.ids.has(door.id)
    && door.position.latitude >= loaded.area.south && door.position.latitude <= loaded.area.north
    && door.position.longitude >= loaded.area.west && door.position.longitude <= loaded.area.east;
  const candidates = doors.filter((door) => !judgedAway(door)).map(asOsmElement);
  const kept = new Set(standaloneGarageEntrances(candidates, others.map(asOsmElement)).map((door) => door.osmId));
  return doors.filter((door) => !kept.has(door.osmRef ?? door.id)).map((door) => door.id);
}

export interface ParkingCacheEntry {
  parking: OsmParking;
  updatedAt: number;
}

export interface ParkingCoverage {
  bounds: BBox;
  fetchedAt: number;
  /** The fetch included zone geometry (street-level search). */
  geometry?: boolean;
}

export interface ParkingCacheSnapshot {
  entries: ParkingCacheEntry[];
  coverage: ParkingCoverage[];
}

interface ParkingCacheEnvelope extends ParkingCacheSnapshot {
  version: typeof PARKING_CACHE_VERSION;
  savedAt: number;
}

export interface DecodedParkingCache {
  snapshot: ParkingCacheSnapshot;
  corrupt: boolean;
  needsRewrite: boolean;
}

export interface ValidatedParkingArray {
  items: OsmParking[];
  validContainer: boolean;
  dropped: number;
}

const EMPTY_SNAPSHOT = (): ParkingCacheSnapshot => ({ entries: [], coverage: [] });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTimestamp(value: unknown, now: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= now + 5 * 60_000;
}

export function isValidLatLng(value: unknown): value is LatLng {
  if (!isRecord(value)) return false;
  const { latitude, longitude } = value;
  return typeof latitude === 'number' && Number.isFinite(latitude) && latitude >= -90 && latitude <= 90
    && typeof longitude === 'number' && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180;
}

function validateGeometry(value: unknown, minimumPoints: number): value is LatLng[] | null {
  return value === null
    || (Array.isArray(value) && value.length >= minimumPoints
      && value.length <= MAX_GEOMETRY_POINTS && value.every(isValidLatLng));
}

export function isValidParking(value: unknown): value is OsmParking {
  if (!isRecord(value)) return false;
  if (typeof value.id !== 'string' || value.id.length === 0 || value.id.length > 80) return false;
  if (!isValidLatLng(value.position)) return false;
  if (!validateGeometry(value.polygon, 3) || !validateGeometry(value.polyline, 2)) return false;
  if (!isRecord(value.tags)) return false;
  // Optional server fields: a corrupt cached fee must never reach the UI.
  if (value.fee !== undefined && !isResolvedFeeInfo(value.fee)) return false;
  if (value.entrance !== undefined && value.entrance !== null && !isValidLatLng(value.entrance)) return false;
  if (value.osmRef !== undefined && value.osmRef !== null && typeof value.osmRef !== 'string') return false;
  return Object.entries(value.tags).every(
    ([key, tag]) => key.length > 0 && key.length <= 200 && typeof tag === 'string' && tag.length <= 2_000,
  );
}

/** Validate an untrusted provider/persistence payload and deduplicate by OSM id. */
export function validateParkingArray(value: unknown): ValidatedParkingArray {
  if (!Array.isArray(value)) return { items: [], validContainer: false, dropped: 0 };

  const byId = new Map<string, OsmParking>();
  let dropped = 0;
  for (const candidate of value) {
    if (!isValidParking(candidate)) {
      dropped += 1;
      continue;
    }
    byId.set(candidate.id, candidate);
  }
  return { items: Array.from(byId.values()), validContainer: true, dropped };
}

export function isValidBBox(value: unknown): value is BBox {
  if (!isRecord(value)) return false;
  const { south, west, north, east } = value;
  return typeof south === 'number' && Number.isFinite(south) && south >= -90
    && typeof north === 'number' && Number.isFinite(north) && north <= 90 && south < north
    && typeof west === 'number' && Number.isFinite(west) && west >= -180
    && typeof east === 'number' && Number.isFinite(east) && east <= 180 && west < east;
}

function isFresh(timestamp: number, now: number, ttlMs: number): boolean {
  return now - timestamp <= ttlMs;
}

/**
 * Decode versioned data. The legacy v1 array has no timestamps and therefore
 * cannot satisfy the freshness contract. It is intentionally invalidated; in
 * particular, object coordinates are never used to manufacture coverage.
 */
export function decodeParkingCache(
  raw: string | null,
  now = Date.now(),
  ttlMs = PARKING_CACHE_TTL_MS,
): DecodedParkingCache {
  if (!raw) return { snapshot: EMPTY_SNAPSHOT(), corrupt: false, needsRewrite: false };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return { snapshot: EMPTY_SNAPSHOT(), corrupt: true, needsRewrite: false };
  }

  if (Array.isArray(parsed)) {
    return {
      snapshot: EMPTY_SNAPSHOT(),
      corrupt: false,
      needsRewrite: true,
    };
  }

  if (!isRecord(parsed) || parsed.version !== PARKING_CACHE_VERSION
      || !isTimestamp(parsed.savedAt, now)
      || !Array.isArray(parsed.entries) || !Array.isArray(parsed.coverage)) {
    return { snapshot: EMPTY_SNAPSHOT(), corrupt: true, needsRewrite: false };
  }

  const entries: ParkingCacheEntry[] = [];
  let dropped = 0;
  for (const candidate of parsed.entries) {
    if (!isRecord(candidate) || !isValidParking(candidate.parking)
        || !isTimestamp(candidate.updatedAt, now) || !isFresh(candidate.updatedAt, now, ttlMs)) {
      dropped += 1;
      continue;
    }
    entries.push({ parking: candidate.parking, updatedAt: candidate.updatedAt });
  }

  const coverage: ParkingCoverage[] = [];
  for (const candidate of parsed.coverage) {
    if (!isRecord(candidate) || !isValidBBox(candidate.bounds)
        || !isTimestamp(candidate.fetchedAt, now) || !isFresh(candidate.fetchedAt, now, ttlMs)) {
      dropped += 1;
      continue;
    }
    coverage.push({
      bounds: candidate.bounds,
      fetchedAt: candidate.fetchedAt,
      ...(candidate.geometry === true ? { geometry: true } : {}),
    });
  }

  const boundedEntries = newestEntries(entries, MAX_PERSISTED_PARKINGS);
  const boundedCoverage = compactCoverage(coverage);
  const bounded = boundedEntries.length !== entries.length || boundedCoverage.length !== coverage.length;
  return {
    snapshot: { entries: boundedEntries, coverage: boundedCoverage },
    corrupt: false,
    needsRewrite: dropped > 0 || bounded,
  };
}

export function newestEntries(entries: ParkingCacheEntry[], limit: number): ParkingCacheEntry[] {
  const unique = new Map<string, ParkingCacheEntry>();
  for (const entry of [...entries].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (!unique.has(entry.parking.id)) unique.set(entry.parking.id, entry);
  }
  return Array.from(unique.values()).slice(0, limit);
}

/** Squared ground distance (degrees², longitude scaled by cos(latitude)). */
function groundDistanceSq(a: LatLng, b: LatLng): number {
  const dLat = a.latitude - b.latitude;
  const dLon = (a.longitude - b.longitude) * Math.cos((b.latitude * Math.PI) / 180);
  return dLat * dLat + dLon * dLon;
}

/**
 * Keep at most `limit` entries (one per id, the newest version). With an
 * `anchor` (the current view centre) the nearest are kept and the result is
 * ordered nearest-first; without one, newest-first.
 */
export function nearestEntries(
  entries: ParkingCacheEntry[],
  limit: number,
  anchor: LatLng | null,
): ParkingCacheEntry[] {
  const unique = newestEntries(entries, Number.POSITIVE_INFINITY);
  if (!anchor) return unique.slice(0, limit);
  return unique
    .map((entry) => ({ entry, distance: groundDistanceSq(entry.parking.position, anchor) }))
    .sort((a, b) => a.distance - b.distance || b.entry.updatedAt - a.entry.updatedAt)
    .slice(0, limit)
    .map(({ entry }) => entry);
}

export interface EvictionCandidate {
  id: string;
  position: LatLng;
  updatedAt: number;
  /** From the bundled OSM snapshot: never evicted, not counted against the limit. */
  bundled?: boolean;
}

/**
 * Which cached parkings to drop so at most `limit` LIVE parkings remain.
 * Bundled-snapshot parkings are never evicted and not counted (they can always
 * be re-merged from the bundle). Never the `protectedIds` (the batch just
 * loaded) unless they alone exceed the limit; otherwise the FARTHEST from
 * `anchor` (the current view centre) go first, so what the user is looking at
 * stays. Without an anchor the oldest go first.
 */
export function planMemoryEviction(
  candidates: readonly EvictionCandidate[],
  limit: number,
  anchor: LatLng | null,
  protectedIds: ReadonlySet<string> = new Set(),
): string[] {
  const live = candidates.filter((candidate) => candidate.bundled !== true);
  if (live.length <= limit) return [];
  const ranked = live
    .map((candidate) => ({
      candidate,
      isProtected: protectedIds.has(candidate.id),
      distance: anchor ? groundDistanceSq(candidate.position, anchor) : 0,
    }))
    .sort((a, b) => {
      if (a.isProtected !== b.isProtected) return a.isProtected ? -1 : 1;
      if (a.distance !== b.distance) return a.distance - b.distance;
      return b.candidate.updatedAt - a.candidate.updatedAt;
    });
  return ranked.slice(Math.max(0, limit)).map(({ candidate }) => candidate.id);
}

/**
 * Coverage rectangles promise "every parking of that response is cached".
 * After some parkings were dropped, only the rectangles that contained one of
 * them lose that promise — the rest stay valid (no needless refetch).
 */
export function pruneCoverage(coverage: ParkingCoverage[], removed: readonly LatLng[]): ParkingCoverage[] {
  if (removed.length === 0) return coverage;
  return coverage.filter(({ bounds }) => !removed.some((point) =>
    point.latitude >= bounds.south && point.latitude <= bounds.north
    && point.longitude >= bounds.west && point.longitude <= bounds.east));
}

/** Keep exact successful rectangles; only exact duplicates are collapsed. */
export function compactCoverage(coverage: ParkingCoverage[]): ParkingCoverage[] {
  const deduped = new Map<string, ParkingCoverage>();
  for (const item of [...coverage].sort((a, b) => b.fetchedAt - a.fetchedAt)) {
    const b = item.bounds;
    const key = `${b.south},${b.west},${b.north},${b.east},${item.geometry === true}`;
    if (!deduped.has(key)) deduped.set(key, item);
  }
  return Array.from(deduped.values()).slice(0, MAX_COVERAGE_RECTS);
}

/** Preserve optional geometry while fresh viewport data updates position/tags. */
export function mergeParking(existing: OsmParking | undefined, incoming: OsmParking): OsmParking {
  if (!existing) return incoming;
  return {
    ...incoming,
    polygon: incoming.polygon ?? existing.polygon,
    polyline: incoming.polyline ?? existing.polyline,
  };
}

function envelopeJson(entries: ParkingCacheEntry[], coverage: ParkingCoverage[], now: number): string {
  const envelope: ParkingCacheEnvelope = {
    version: PARKING_CACHE_VERSION,
    savedAt: now,
    entries,
    coverage,
  };
  return JSON.stringify(envelope);
}

/**
 * Bound both item count and serialized size before touching AsyncStorage.
 * With an `anchor` (the current view centre) the nearest parkings are kept and
 * the farthest lose their zone shapes first; coverage is dropped only for
 * rectangles that contained a dropped parking.
 */
export function encodeParkingCache(
  snapshot: ParkingCacheSnapshot,
  now = Date.now(),
  anchor: LatLng | null = null,
): string {
  let entries = nearestEntries(snapshot.entries, MAX_PERSISTED_PARKINGS, anchor);
  let coverage = compactCoverage(snapshot.coverage);
  if (entries.length < snapshot.entries.length) {
    const kept = new Set(entries);
    coverage = pruneCoverage(coverage, snapshot.entries
      .filter((entry) => !kept.has(entry))
      .map((entry) => entry.parking.position));
  }

  let json = envelopeJson(entries, coverage, now);
  if (json.length <= MAX_CACHE_JSON_CHARS) return json;

  // Over budget. Work on per-entry serialized sizes (linear) instead of
  // re-serialising the whole envelope after every change (quadratic — seconds
  // of JS-thread time once entries carry server fee details).
  const entryChars = (entry: ParkingCacheEntry) => JSON.stringify(entry).length + 1; // + comma
  const sizes = entries.map(entryChars);
  let total = json.length;

  // Geometry is an optional enhancement. Strip the oldest rings first while
  // retaining marker data and therefore the validity of exact coverage.
  let strippedGeometry = false;
  for (let i = entries.length - 1; total > MAX_CACHE_JSON_CHARS && i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry.parking.polygon || entry.parking.polyline) {
      entries[i] = { ...entry, parking: { ...entry.parking, polygon: null, polyline: null } };
      const size = entryChars(entries[i]);
      total -= sizes[i] - size;
      sizes[i] = size;
      strippedGeometry = true;
    }
  }
  // Areas whose shapes were dropped must not claim "loaded with geometry",
  // or zones there would never be fetched again.
  if (strippedGeometry) {
    coverage = coverage.map(({ bounds, fetchedAt }) => ({ bounds, fetchedAt }));
  }

  if (total > MAX_CACHE_JSON_CHARS) {
    // Dropping entries (the farthest / oldest, at the end) invalidates the
    // exact coverage that contained them. The estimate keeps all coverage, so
    // pruning it afterwards can only shrink the result.
    let keep = entries.length;
    while (total > MAX_CACHE_JSON_CHARS && keep > 0) {
      keep -= 1;
      total -= sizes[keep];
    }
    coverage = pruneCoverage(coverage, entries.slice(keep).map((entry) => entry.parking.position));
    entries = entries.slice(0, keep);
  }

  json = envelopeJson(entries, coverage, now);
  // Safety net for estimate drift: never exceed the budget.
  while (json.length > MAX_CACHE_JSON_CHARS && entries.length > 0) {
    const dropped = entries[entries.length - 1];
    entries = entries.slice(0, -1);
    coverage = pruneCoverage(coverage, [dropped.parking.position]);
    json = envelopeJson(entries, coverage, now);
  }

  return json;
}

function bboxArea(bounds: BBox): number {
  return Math.max(0, bounds.east - bounds.west) * Math.max(0, bounds.north - bounds.south);
}

function intersectBBox(a: BBox, b: BBox): BBox | null {
  const south = Math.max(a.south, b.south);
  const west = Math.max(a.west, b.west);
  const north = Math.min(a.north, b.north);
  const east = Math.min(a.east, b.east);
  return south < north && west < east ? { south, west, north, east } : null;
}

/** Exact union coverage, avoiding double-counting overlapping fetched views. */
export function coveredFraction(target: BBox, coverage: ParkingCoverage[]): number {
  const total = bboxArea(target);
  if (total <= 0) return 0;
  const intersections = coverage
    .map((item) => intersectBBox(target, item.bounds))
    .filter((item): item is BBox => item !== null);
  if (intersections.length === 0) return 0;

  const xs = Array.from(new Set(intersections.flatMap((item) => [item.west, item.east])))
    .sort((a, b) => a - b);
  let area = 0;
  for (let i = 0; i < xs.length - 1; i += 1) {
    const left = xs[i];
    const right = xs[i + 1];
    if (right <= left) continue;
    const intervals = intersections
      .filter((item) => item.west < right && item.east > left)
      .map((item) => [item.south, item.north] as const)
      .sort((a, b) => a[0] - b[0]);
    if (intervals.length === 0) continue;

    let coveredY = 0;
    let start = intervals[0][0];
    let end = intervals[0][1];
    for (let j = 1; j < intervals.length; j += 1) {
      const [nextStart, nextEnd] = intervals[j];
      if (nextStart <= end) end = Math.max(end, nextEnd);
      else {
        coveredY += end - start;
        start = nextStart;
        end = nextEnd;
      }
    }
    coveredY += end - start;
    area += (right - left) * coveredY;
  }

  return Math.min(1, area / total);
}

export function isContainedInAny(target: BBox, coverage: ParkingCoverage[]): boolean {
  return coverage.some(({ bounds }) => target.south >= bounds.south && target.west >= bounds.west
    && target.north <= bounds.north && target.east <= bounds.east);
}

// ─── Restoring the persisted cache next to the bundled snapshot ──────────────
// The bundled snapshot can be merged BEFORE the AsyncStorage restore finishes
// (the first viewport load races the hydration). Bundled items carry the
// snapshot's date, so a newer live record restored afterwards must win —
// otherwise the live record is lost and later dropped from storage too.

/** What is cached for an id right now (for the restore decision). */
export interface CachedEntryState {
  updatedAt: number;
  /** The cached version came from the bundled snapshot. */
  bundled:   boolean;
}

/**
 * Whether a persisted entry replaces what is cached for its id. A live entry
 * fetched at/after the snapshot date always replaces a bundled one; otherwise
 * the newer `updatedAt` wins. Pure.
 */
export function restoredEntryWins(
  existing: CachedEntryState | null,
  entry: ParkingCacheEntry,
  snapshotGeneratedAtMs: number | null,
): boolean {
  if (!existing) return true;
  if (existing.bundled) {
    const fetchedAt = entry.parking.fetchedAt ?? entry.updatedAt;
    return snapshotGeneratedAtMs === null || fetchedAt >= snapshotGeneratedAtMs;
  }
  return entry.updatedAt > existing.updatedAt;
}

/**
 * OSM ids whose server twin is among `entries`: a server record (`backend`,
 * with `osmRef`) carries the multi-source status, so its plain OSM copy (e.g.
 * from the snapshot, fee=no → "Free · unverified") must not be shown beside it.
 */
export function osmTwinsReplacedBy(entries: readonly ParkingCacheEntry[]): string[] {
  const twins: string[] = [];
  for (const { parking } of entries) {
    if (parking.dataSource === 'backend' && parking.osmRef) twins.push(parking.osmRef);
  }
  return twins;
}

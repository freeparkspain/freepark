/**
 * overpassService.ts
 *
 * Загружает парковки из OpenStreetMap через Overpass API.
 *
 * ── Двухуровневая загрузка геометрии ────────────────────────────────────────
 *
 * Полный контур (`out geom`) каждой зоны раздувает payload bulk-запроса в
 * разы и было основной причиной долгой загрузки — поэтому он больше НЕ
 * запрашивается за один раз для всего вьюпорта:
 *
 *   1. buildOverpassQuery — лёгкий `out center`: только координаты + теги.
 *      Этого достаточно для маркеров/кластеров и держит первую отрисовку
 *      быстрой даже над широкими областями.
 *   2. fetchParkingGeometryBatch — точный `out geom`, но ТОЛЬКО для зон,
 *      реально видимых при близком зуме (useMapParkings.loadZoneGeometry
 *      собирает их id и шлёт один комбинированный запрос вместо N лазерных).
 *
 * out center → для way/relation: center: {lat, lon}      — центр (иконка)
 * out geom   → для way/relation: geometry: [{lat, lon}…] — контур (Polygon/Polyline)
 *
 * ── Парсинг геометрии OSM ───────────────────────────────────────────────────
 *
 *   node      → lat/lon напрямую; polygon = null
 *   way       → el.geometry[] даёт контур
 *               замкнутый (first == last) → Polygon (parking area)
 *               незамкнутый               → Polyline (street_side / lane)
 *   relation  → берём первый outer-контур из members
 */

import { LatLng, OsmParking } from '../types/parking';
import { isRestrictedParking } from '../utils/parking';
import { isParkingEntrance, standaloneGarageEntrances } from '../shared/osm/entrances';
import {
  ParsedOsmElement,
  computeCenter,
  isClosedRing,
  isOverpassEnvelope,
  osmGeoToCoords as sharedOsmGeoToCoords,
  overpassRuntimeError,
  parseOsmCoordinate,
  parseOsmElement,
  relationOuterRing,
} from '../shared/osm/elements';
import { t } from '../i18n';

// ─── Mirror pools ─────────────────────────────────────────────────────────────
//
// Bulk viewport queries (fetchParkingData) and lightweight geometry queries
// (fetchParkingGeometry / fetchParkingGeometryBatch) use SEPARATE mirror pools
// (separate blacklists/cooldowns) so one query type can't poison the other —
// a heavy bulk query timing out on a loaded mirror doesn't exile it from fast
// single-element geometry lookups too.
//
// Both pools race every non-blacklisted mirror IN PARALLEL (fetchParallel)
// rather than trying them one at a time: real-world testing showed 2-4 of the
// 6 mirrors failing simultaneously is common, and a sequential try-in-order
// meant the user waited through every dead mirror's own timeout before ever
// reaching a live one (worst case: N × timeout, stacked). Racing them means
// only the FASTEST response matters — a dead mirror's failure latency no
// longer adds to the total wait at all.

// `maps.mail.ru` verified against a real Málaga query (returns actual parking
// data, not just HTTP 200) — kept first since the other 5 have repeatedly
// shown simultaneous failures in testing. If adding a new candidate, verify
// it the same way: `?data=[out:json];node["amenity"="parking"](36.7196,-4.4232,36.7315,-4.4142);out;`
// — an earlier candidate (overpass.osm.ch) responded fine but turned out to
// be a Switzerland-only regional mirror that silently returns zero results
// for Spain, which is worse than a mirror that's simply offline.
// overpass.nchc.org.tw was removed (2026-10-12): its hostname no longer
// resolves, so it only added a failing request to every race.
const OVERPASS_MIRRORS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.openstreetmap.ru/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
];

// Race at most this many mirrors per query (fastest first). Racing every
// mirror on every tap multiplied the load on shared public servers — which
// rate-limit or block busy client IPs — for no gain once one mirror answers.
const MAX_PARALLEL_MIRRORS = 3;

// A mirror whose connection fails outright (DNS failure, connection refused,
// host unreachable) is skipped for longer than one that was merely slow.
const UNREACHABLE_BLACKLIST_MS = 3 * 60_000;

// ── Bulk pool (viewport queries) ──────────────────────────────────────────────
// Busy public mirrors can need 10–20 s even for a small viewport (measured
// 2026-10-12: maps.mail.ru answered a tiny Málaga query in 11–20 s while the
// others were unreachable). The race still returns on the FIRST answer, so a
// long cut-off only matters when every raced mirror is slow.
const BULK_PER_MIRROR_MS        = 25_000;
const BULK_BLACKLIST_MS         = 5 * 60_000;
// Cooldown after every mirror fails at once — stops a user mashing "Search
// this area" from re-racing 6 already-just-failed servers on every tap.
const BULK_ALL_FAIL_COOLDOWN_MS = 15_000;
const bulkFailed                = new Map<string, number>();
let   bulkFastest: string | null = null;
let   bulkFastestMs              = Infinity;
let   bulkAllFailedUntil         = 0;

// ── Geo pool (single-element / batched geometry) ──────────────────────────────
// `out geom` for a batch of parking ways returns full polygon rings and is much
// heavier than the `out center` bulk query — it legitimately needs longer than
// the old 5 s (which timed out even on the mirror that answers bulk in <1 s).
const GEO_PER_MIRROR_MS   = 25_000;
const GEO_BLACKLIST_MS    = 30_000; // re-admit mirrors fairly quickly — brief instability shouldn't lock for long
// Geometry is a best-effort enhancement (zone outlines); when the whole geo
// network is unreachable, back off for a while instead of retrying every search.
const GEO_ALL_FAIL_COOLDOWN_MS = 45_000;
const geoFailed           = new Map<string, number>();
let   geoFastest: string | null = null;
let   geoFastestMs               = Infinity;
let   geoAllFailedUntil          = 0;        // global cooldown after total blackout

// ── Shared fetch helper ───────────────────────────────────────────────────────

interface Pool {
  failed:            Map<string, number>;
  fastest:           string | null;
  fastestMs:         number;
  perMirrorMs:       number;
  blacklistMs:       number;
  allFailedUntil:    number;
  allFailCooldownMs: number;
  setFastest:        (url: string, ms: number) => void;
  addFailed:         (url: string, until: number) => void;
  setAllFailedUntil: (until: number) => void;
}

const BULK_POOL: Pool = {
  failed:      bulkFailed,
  get fastest()   { return bulkFastest;   },
  get fastestMs() { return bulkFastestMs; },
  perMirrorMs: BULK_PER_MIRROR_MS,
  blacklistMs: BULK_BLACKLIST_MS,
  get allFailedUntil() { return bulkAllFailedUntil; },
  allFailCooldownMs: BULK_ALL_FAIL_COOLDOWN_MS,
  setFastest:  (url, ms) => { bulkFastest = url; bulkFastestMs = ms; },
  addFailed:   (url, until) => bulkFailed.set(url, until),
  setAllFailedUntil: (until) => { bulkAllFailedUntil = until; },
};

const GEO_POOL: Pool = {
  failed:      geoFailed,
  get fastest()   { return geoFastest;   },
  get fastestMs() { return geoFastestMs; },
  perMirrorMs: GEO_PER_MIRROR_MS,
  blacklistMs: GEO_BLACKLIST_MS,
  get allFailedUntil() { return geoAllFailedUntil; },
  allFailCooldownMs: GEO_ALL_FAIL_COOLDOWN_MS,
  setFastest:  (url, ms) => { geoFastest = url; geoFastestMs = ms; },
  addFailed:   (url, until) => geoFailed.set(url, until),
  setAllFailedUntil: (until) => { geoAllFailedUntil = until; },
};

/** Raised when no mirror could answer — carries a user-facing message. */
export class OverpassUnavailableError extends Error {
  constructor(message: string, readonly retryInMs: number) {
    super(message);
    this.name = 'OverpassUnavailableError';
  }
}

// ── Parallel fetch — races the healthiest mirrors simultaneously ─────────────
// Only the fastest SUCCESSFUL response matters; a dead/slow mirror's own
// timeout never adds to the total wait. Worst case (every raced mirror down)
// is one perMirrorMs timeout, not N of them stacked sequentially.
//
// Cancellation: Expo's native fetch (SDK 57) rejects a cancelled request with
// `FetchRequestCanceledException`, NOT an error named "AbortError". Whether a
// rejection is a cancellation is therefore decided by OUR controller's state
// (`ctrl.signal.aborted`), never by the error's name — otherwise every race
// loser was blacklisted as "failed" and after a few searches every mirror was
// blacklisted at once.
async function fetchParallel(
  query:       string,
  pool:        Pool,
  poolLabel:   string,
  userSignal?: AbortSignal,
): Promise<unknown> {
  const now = Date.now();

  if (now < pool.allFailedUntil) {
    const retryInMs = pool.allFailedUntil - now;
    throw new OverpassUnavailableError(
      t('OpenStreetMap servers are busy — try again in {seconds} s.', { seconds: Math.ceil(retryInMs / 1000) }),
      retryInMs,
    );
  }

  let candidates = OVERPASS_MIRRORS.filter(url => (pool.failed.get(url) ?? 0) <= now);
  if (candidates.length === 0) {
    // Everything is blacklisted: retry only the mirrors that become available
    // soonest instead of hammering every (possibly unreachable) host again.
    console.warn(`[overpassService] all ${poolLabel} mirrors blacklisted — retrying the soonest-available`);
    candidates = [...OVERPASS_MIRRORS]
      .sort((a, b) => (pool.failed.get(a) ?? 0) - (pool.failed.get(b) ?? 0))
      .slice(0, MAX_PARALLEL_MIRRORS);
  }

  const fastest = pool.fastest;
  if (fastest && candidates.includes(fastest) && candidates[0] !== fastest) {
    candidates = [fastest, ...candidates.filter(u => u !== fastest)];
  }
  candidates = candidates.slice(0, MAX_PARALLEL_MIRRORS);

  // One AbortController per mirror so the winner can cancel the rest.
  const ctrls = candidates.map(() => new AbortController());
  const cancelAll = () => ctrls.forEach(c => c.abort());
  userSignal?.addEventListener('abort', cancelAll, { once: true });

  const errors: string[] = [];

  const attempts = candidates.map((url, i) => {
    const ctrl = ctrls[i];
    const host = url.split('/')[2];
    const t0   = Date.now();

    const timer = setTimeout(() => {
      pool.addFailed(url, now + pool.blacklistMs);
      errors.push(`${host}:timeout`);
      console.warn(`[overpassService] ${host} → timeout — blacklisted`);
      ctrl.abort();
    }, pool.perMirrorMs);
    let responded = false;

    return fetch(`${url}?data=${encodeURIComponent(query)}`, { signal: ctrl.signal })
      .then(async res => {
        clearTimeout(timer);
        responded = true;
        if (!res.ok) {
          if (res.status === 504 || res.status === 429 || res.status === 503) {
            pool.addFailed(url, now + pool.blacklistMs);
            console.warn(`[overpassService] ${host} → HTTP ${res.status} — blacklisted`);
          }
          errors.push(`${host}:${res.status}`);
          throw new Error(`Overpass HTTP ${res.status}`);
        }
        const json    = await res.json();
        // HTTP 200, but the server gave up half-way: an empty or cut-short
        // list. Treat it as a failed answer, not as "no parking here".
        const runtimeError = overpassRuntimeError(json);
        if (runtimeError) throw new Error(`Overpass runtime error: ${runtimeError}`);
        const elapsed = Date.now() - t0;
        if (elapsed < pool.fastestMs) pool.setFastest(url, elapsed);
        console.log(`[overpassService] ${host} OK in ${elapsed} ms`);
        return json;
      })
      .catch(err => {
        clearTimeout(timer);
        // Our own controller was aborted: this mirror's timeout already
        // handled it above, OR a sibling won the race / the caller superseded
        // the request. Neither is a failure of THIS mirror — no blacklist, no
        // log (see the cancellation note above fetchParallel).
        if (ctrl.signal.aborted) throw err;
        if (responded) {
          // HTTP error or bad body — already classified above.
          if (err instanceof Error && err.message.startsWith('Overpass runtime error')) {
            // This query was too heavy — the mirror itself is healthy.
            errors.push(`${host}:runtime-error`);
            console.warn(`[overpassService] ${host} → ${err.message}`);
          } else if (!(err instanceof Error && err.message.startsWith('Overpass HTTP'))) {
            pool.addFailed(url, now + pool.blacklistMs);
            errors.push(`${host}:bad-response`);
          }
          throw err;
        }
        // The request never got a response: DNS failure, refused or dropped
        // connection. Skip this host for longer.
        pool.addFailed(url, now + Math.max(pool.blacklistMs, UNREACHABLE_BLACKLIST_MS));
        errors.push(`${host}:unreachable`);
        console.warn(`[overpassService] ${host} → unreachable (${err instanceof Error ? err.message : String(err)})`);
        throw err;
      });
  });

  try {
    const result = await Promise.any(attempts);
    cancelAll();
    userSignal?.removeEventListener('abort', cancelAll);
    return result;
  } catch {
    userSignal?.removeEventListener('abort', cancelAll);
    if (userSignal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    pool.setAllFailedUntil(Date.now() + pool.allFailCooldownMs);
    console.warn(`[overpassService] no ${poolLabel} mirror answered [${errors.join(' | ')}]`);
    throw new OverpassUnavailableError(
      t('OpenStreetMap servers are not responding right now. Saved parkings are still shown — try again in a minute.'),
      pool.allFailCooldownMs,
    );
  }
}

// ─── Запрос ───────────────────────────────────────────────────────────────────

/** Memory a mirror may use for one viewport query (whole city ≈ 32 MB). */
const MAX_QUERY_MEMORY_BYTES = 64_000_000;

export function buildOverpassQuery(
  south: number, west: number, north: number, east: number,
  withGeometry = false,
): string {
  const bbox = `${south},${west},${north},${east}`;
  // Wide views: lightweight `out center` (positions + tags only) keeps the
  // query fast even over a whole district; geometry for zones visible at
  // close zoom is then fetched on demand (fetchParkingGeometryBatch).
  // Street-level views (`withGeometry`): `out geom` returns the zone shapes in
  // the SAME request — measured 2026-10-12 on a zoom-15 Málaga view: 121
  // elements / ~105 KB. One request that succeeds beats a second geometry
  // request that a slow public mirror often never answers.
  // Server timeout 25 s: busy mirrors needed 11–20 s even for small views.
  // maxsize: the old 2 MB limit made a city-wide search "run out of memory" on
  // the server (it asked for 32 MB, 2026-12-25), which returned no parkings.
  return `[out:json][timeout:25][maxsize:${MAX_QUERY_MEMORY_BYTES}];
(
  node["amenity"="parking"](${bbox});
  way["amenity"="parking"](${bbox});
  relation["amenity"="parking"](${bbox});
  way["parking"="street_side"](${bbox});
  way["parking"="lane"](${bbox});
  node["parking"="street_side"](${bbox});
  node["parking"="lane"](${bbox});
  node["amenity"="parking_entrance"](${bbox});
  way["highway"]["parking:left"~"^(yes|lane|street_side|on_kerb|half_on_kerb|shoulder)$"](${bbox});
  way["highway"]["parking:right"~"^(yes|lane|street_side|on_kerb|half_on_kerb|shoulder)$"](${bbox});
  way["highway"]["parking:both"~"^(yes|lane|street_side|on_kerb|half_on_kerb|shoulder)$"](${bbox});
);
${withGeometry ? 'out geom qt;' : 'out center;'}`;
}

// ─── HTTP запрос ──────────────────────────────────────────────────────────────

export async function fetchParkingData(
  south: number, west: number, north: number, east: number,
  signal?: AbortSignal,
  withGeometry = false,
): Promise<OsmParking[]> {
  const query = buildOverpassQuery(south, west, north, east, withGeometry);
  const json  = await fetchParallel(query, BULK_POOL, 'bulk', signal);
  return parseOverpassData(json);
}

// ─── Парсинг ответа Overpass ──────────────────────────────────────────────────
// Element parsing lives in shared/osm/elements.ts so the API importer parses
// Overpass exactly like the app. The app additionally drops parkings an
// ordinary driver cannot use (private/permit/residents). Customer car parks
// (supermarkets, shopping centres) stay on the map, labelled "Customers only"
// — they never count as free (shared/parking/eligibility: verdict restricted).

export { isOverpassEnvelope, computeCenter };

export function parseOverpassData(json: unknown): OsmParking[] {
  if (!isOverpassEnvelope(json)) return [];
  const parkings: ParsedOsmElement[] = [];
  const entrances: ParsedOsmElement[] = [];
  for (const element of json.elements) {
    const parsed = parseOsmElement(element);
    if (!parsed) continue;
    if (isParkingEntrance(parsed.tags)) entrances.push(parsed);
    else parkings.push(parsed);
  }
  // Compared with ALL mapped parkings (also private ones): the door of a
  // private garage must not come back as a public parking.
  const garages = standaloneGarageEntrances(entrances, parkings);
  const byId = new Map<string, OsmParking>();
  for (const parsed of [...parkings, ...garages]) {
    if (isRestrictedParking(parsed.tags)) continue;
    byId.set(parsed.osmId, {
      id:       parsed.osmId,
      position: parsed.position,
      polygon:  parsed.polygon,
      polyline: parsed.polyline,
      tags:     parsed.tags,
    });
  }
  return Array.from(byId.values());
}

const osmGeoToCoords = sharedOsmGeoToCoords;
const isClosed = isClosedRing;

// ─── Selected parking access context ─────────────────────────────────────────
// This deliberately stays out of the viewport query. Access roads can contain
// a lot of geometry, while they are only useful after the user selects one
// parking zone and asks the app to choose a sensible route destination.

export interface ParkingAccessContext {
  entrances: LatLng[];
  serviceWays: LatLng[][];
}

const ACCESS_MIN_RADIUS_METERS = 50;
const ACCESS_MAX_RADIUS_METERS = 250;
const ACCESS_GEOMETRY_MARGIN_METERS = 40;
const ACCESS_MAX_ENTRANCES = 64;
const ACCESS_MAX_SERVICE_WAYS = 128;
const ACCESS_MAX_POINTS_PER_WAY = 2_048;
const EARTH_RADIUS_METERS = 6_371_000;

function isAccessCoordinate(value: unknown): value is LatLng {
  if (!value || typeof value !== 'object') return false;
  const point = value as Partial<LatLng>;
  return typeof point.latitude === 'number'
    && Number.isFinite(point.latitude)
    && point.latitude >= -90
    && point.latitude <= 90
    && typeof point.longitude === 'number'
    && Number.isFinite(point.longitude)
    && point.longitude >= -180
    && point.longitude <= 180;
}

function accessCoordinateKey(point: LatLng): string {
  // Six decimal places are precise to roughly 0.1 m at Malaga's latitude and
  // collapse duplicate Overpass elements without merging distinct entrances.
  return `${point.latitude.toFixed(6)},${point.longitude.toFixed(6)}`;
}

function distanceMeters(a: LatLng, b: LatLng): number {
  const toRadians = (degrees: number) => degrees * Math.PI / 180;
  const dLat = toRadians(b.latitude - a.latitude);
  const dLon = toRadians(b.longitude - a.longitude);
  const lat1 = toRadians(a.latitude);
  const lat2 = toRadians(b.latitude);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Search radius for a single selected parking, including a small road margin. */
export function calculateParkingAccessRadius(parking: OsmParking): number {
  const center = parking?.position;
  if (!isAccessCoordinate(center)) return ACCESS_MIN_RADIUS_METERS;

  const geometry = parking.polygon ?? parking.polyline ?? [];
  let extent = 0;
  for (const point of geometry) {
    if (isAccessCoordinate(point)) {
      extent = Math.max(extent, distanceMeters(center, point));
    }
  }

  return Math.max(
    ACCESS_MIN_RADIUS_METERS,
    Math.min(ACCESS_MAX_RADIUS_METERS, Math.ceil(extent + ACCESS_GEOMETRY_MARGIN_METERS)),
  );
}

/** A bounded Overpass query used only for the parking currently selected. */
export function buildParkingAccessQuery(parking: OsmParking): string {
  if (!isAccessCoordinate(parking?.position)) {
    throw new Error('Cannot load parking access context: invalid parking position');
  }

  const { latitude, longitude } = parking.position;
  const radius = calculateParkingAccessRadius(parking);
  const around = `(around:${radius},${latitude},${longitude})`;

  return `[out:json][timeout:10][maxsize:${MAX_QUERY_MEMORY_BYTES}];
(
  node["amenity"="parking_entrance"]["access"!~"^(no|private)$"]["vehicle"!~"^(no|private)$"]["motor_vehicle"!~"^(no|private)$"]${around};
  way["highway"="service"]["access"!~"^(no|private)$"]["vehicle"!~"^(no|private)$"]["motor_vehicle"!~"^(no|private)$"]${around};
);
out geom qt;`;
}

function isDrivableServiceWay(tags: unknown): boolean {
  if (!tags || typeof tags !== 'object') return false;
  const values = tags as Record<string, unknown>;
  if (values.highway !== 'service') return false;

  const access = values.access;
  const vehicle = values.vehicle;
  const motorVehicle = values.motor_vehicle;
  return access !== 'no'
    && access !== 'private'
    && vehicle !== 'no'
    && vehicle !== 'private'
    && motorVehicle !== 'no'
    && motorVehicle !== 'private';
}

function isDrivableParkingEntrance(tags: unknown): boolean {
  if (!tags || typeof tags !== 'object') return false;
  const values = tags as Record<string, unknown>;
  if (values.amenity !== 'parking_entrance') return false;
  return values.access !== 'no'
    && values.access !== 'private'
    && values.vehicle !== 'no'
    && values.vehicle !== 'private'
    && values.motor_vehicle !== 'no'
    && values.motor_vehicle !== 'private';
}

function dedupeConsecutiveCoordinates(points: LatLng[]): LatLng[] {
  const result: LatLng[] = [];
  let previousKey: string | null = null;
  for (const point of points) {
    const key = accessCoordinateKey(point);
    if (key !== previousKey) result.push(point);
    previousKey = key;
  }
  return result;
}

function serviceWayKey(points: LatLng[]): string {
  const forward = points.map(accessCoordinateKey).join(';');
  const reverse = [...points].reverse().map(accessCoordinateKey).join(';');
  return forward < reverse ? forward : reverse;
}

/** Runtime-safe parser for the selected-parking access query. */
export function parseParkingAccessContext(payload: unknown): ParkingAccessContext {
  const empty: ParkingAccessContext = { entrances: [], serviceWays: [] };
  if (!payload || typeof payload !== 'object') return empty;

  const elements = (payload as { elements?: unknown }).elements;
  if (!Array.isArray(elements)) return empty;

  const entrances: LatLng[] = [];
  const serviceWays: LatLng[][] = [];
  const entranceKeys = new Set<string>();
  const serviceWayKeys = new Set<string>();

  for (const rawElement of elements) {
    if (!rawElement || typeof rawElement !== 'object') continue;
    const element = rawElement as {
      type?: unknown;
      lat?: unknown;
      lon?: unknown;
      tags?: unknown;
      geometry?: unknown;
    };

    if (element.type === 'node') {
      if (!isDrivableParkingEntrance(element.tags)) continue;
      const point = parseOsmCoordinate(element);
      if (!point) continue;
      const key = accessCoordinateKey(point);
      if (!entranceKeys.has(key) && entrances.length < ACCESS_MAX_ENTRANCES) {
        entranceKeys.add(key);
        entrances.push(point);
      }
      continue;
    }

    if (element.type !== 'way' || !isDrivableServiceWay(element.tags)) continue;
    if (!Array.isArray(element.geometry)) continue;

    const parsedPoints = element.geometry
      .slice(0, ACCESS_MAX_POINTS_PER_WAY)
      .map(parseOsmCoordinate)
      .filter((point): point is LatLng => point !== null);
    const points = dedupeConsecutiveCoordinates(parsedPoints);
    if (points.length < 2) continue;

    const key = serviceWayKey(points);
    if (!serviceWayKeys.has(key) && serviceWays.length < ACCESS_MAX_SERVICE_WAYS) {
      serviceWayKeys.add(key);
      serviceWays.push(points);
    }
  }

  return { entrances, serviceWays };
}

export async function fetchParkingAccessContext(
  parking: OsmParking,
  signal?: AbortSignal,
): Promise<ParkingAccessContext> {
  const query = buildParkingAccessQuery(parking);
  const payload = await fetchParallel(query, GEO_POOL, 'geo', signal);
  return parseParkingAccessContext(payload);
}

// ─── Lazy geometry fetch ──────────────────────────────────────────────────────
// Called only when the user taps a marker. Fetches the full ring for one OSM
// element — way or relation — using a targeted `out geom` query.
// Nodes (prefix "n") are single points and have no ring to fetch.

export type GeometryResult = {
  polygon:  LatLng[] | null;
  polyline: LatLng[] | null;
};

export async function fetchParkingGeometry(
  osmId:   string,          // "w123456" | "r123456" | "n123456"
  signal?: AbortSignal,
): Promise<GeometryResult> {
  const prefix = osmId[0];
  const numId  = osmId.slice(1);

  if (prefix === 'n') return { polygon: null, polyline: null };

  const type = prefix === 'w' ? 'way' : 'relation';
  // [timeout:15] — server-side budget; single-element queries normally finish
  // in < 1 s on a healthy mirror, so 15 s is generous but safe for slow ones.
  const query = `[out:json][timeout:15]; ${type}(${numId}); out geom;`;

  const json = await fetchParallel(query, GEO_POOL, 'geo', signal);
  const el   = ((json as { elements: unknown[] }).elements as any[])[0];
  if (!el) return { polygon: null, polyline: null };

  if (type === 'way') {
    const coords = osmGeoToCoords(el.geometry ?? []);
    const closed = isClosed(coords);
    return {
      polygon:  closed && coords.length >= 3 ? coords : null,
      polyline: !closed && coords.length >= 2 ? coords : null,
    };
  }

  // relation: take the first outer member ring
  const coords = relationOuterRing(el.members);
  return {
    polygon:  coords.length >= 4 ? coords : null,
    polyline: null,
  };
}

// ─── Batched geometry fetch (zones visible at close zoom) ────────────────────
// Bridges the gap left by the now-lightweight bulk query: once the camera is
// close enough to show precise zone outlines, useMapParkings collects the ids
// of the on-screen elements still missing geometry and fetches all of their
// rings in ONE combined request — far cheaper than `out geom` over the whole
// viewport, and far cheaper than fetchParkingGeometry called once per zone.
// Nodes are excluded by the caller (single points — nothing to fetch).

export async function fetchParkingGeometryBatch(
  osmIds:  string[],        // e.g. ["w123456", "r987654", …] — no "n…" entries
  signal?: AbortSignal,
): Promise<Map<string, GeometryResult>> {
  const result = new Map<string, GeometryResult>();

  const wayIds      = osmIds.filter(id => id[0] === 'w').map(id => id.slice(1));
  const relationIds = osmIds.filter(id => id[0] === 'r').map(id => id.slice(1));
  if (wayIds.length === 0 && relationIds.length === 0) return result;

  const parts: string[] = [];
  if (wayIds.length)      parts.push(`way(id:${wayIds.join(',')});`);
  if (relationIds.length) parts.push(`relation(id:${relationIds.join(',')});`);

  // [timeout:20] — a batch covers a small, close-zoom viewport (a few dozen
  // elements at most), so this still finishes well within the budget.
  const query = `[out:json][timeout:20][maxsize:${MAX_QUERY_MEMORY_BYTES}];(${parts.join('')});out geom;`;
  const json  = await fetchParallel(query, GEO_POOL, 'geo', signal);

  for (const el of ((json as { elements: unknown[] }).elements as any[])) {
    if (el.type === 'way') {
      const coords = osmGeoToCoords(el.geometry ?? []);
      const closed = isClosed(coords);
      result.set(`w${el.id}`, {
        polygon:  closed && coords.length >= 3 ? coords : null,
        polyline: !closed && coords.length >= 2 ? coords : null,
      });
    } else if (el.type === 'relation') {
      const coords = relationOuterRing(el.members);
      result.set(`r${el.id}`, {
        polygon:  coords.length >= 4 ? coords : null,
        polyline: null,
      });
    }
  }

  return result;
}

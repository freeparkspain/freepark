import { useState, useRef, useCallback, useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Region } from 'react-native-maps';
import { fetchParkingGeometryBatch, GeometryResult } from '../services/overpassService';
import { defaultParkingDataProvider } from '../services/parking/parkingDataProvider';
import { getBundledSnapshot, planSnapshotMerge, snapshotParkingsIn } from '../services/parking/bundledParkings';
import { BBox, LatLng, OsmParking } from '../types/parking';
import { deltaToZoom } from '../utils/geo';
import { osmElementIdOf } from '../utils/parkingFee';
import { freeParkApi } from '../services/api/freeparkApi';
import { normalizeGeometryForParkingTags } from '../utils/parkingGeometry';
import { zoomFromDelta } from '../constants/parkingLod';
import { PARKING_STORAGE_KEY, registerParkingCacheReset } from '../services/cache/parkingCache';
import {
  MAX_MEMORY_PARKINGS,
  ParkingCacheEntry,
  ParkingCoverage,
  EvictionCandidate,
  compactCoverage,
  coveredFraction as exactCoveredFraction,
  decodeParkingCache,
  encodeParkingCache,
  isContainedInAny as isExactlyContainedInAny,
  mergeParking,
  osmTwinsReplacedBy,
  planMemoryEviction,
  restoredEntryWins,
  pruneCoverage,
  redundantGarageDoorIds,
  validateParkingArray,
} from '../services/cache/parkingCacheModel';
import { t } from '../i18n';
import { formatDay } from '../i18n/format';

export type { OsmParking } from '../types/parking';

// ─── Tuning constants ─────────────────────────────────────────────────────────

// zoom 12 matches MALAGA_REGION's own initial view exactly — low enough that
// spots load on first launch (the old MIN_ZOOM=14 silently skipped that fetch,
// which was the real "parkings load so slowly" cause), but no lower: each step
// down roughly doubles the queried area and the result count, and a wider net
// here is what was overwhelming the JS thread (parsing, caching, clustering)
// and presenting as freezes/crashes. Zooming in past 12 still fetches more
// detail for that area as usual — this only bounds how wide the *widest* shot
// can be.
const MIN_ZOOM           = 12;
const COVERAGE_THRESHOLD = 0.90;  // only skip when almost the whole viewport is
                                  // already covered by successful exact rectangles
const COOLDOWN_MS        = 5_000; // back-off window after HTTP 429

const GEOMETRY_DEBOUNCE_MS = 350; // quiet time before batching visible-zone geometry requests
// At/above this zoom a search asks for zone geometry in the SAME request, so
// zones appear even when the separate geometry request would fail.
export const ZONE_GEOMETRY_SEARCH_MIN_ZOOM = 13;
const GEOMETRY_BATCH_LIMIT = 18;  // smaller `out geom` batches complete within the geo timeout on flaky mirrors

// ─── Persistence ─────────────────────────────────────────────────────────────

/** AsyncStorage key — shared with the cache module (single source of truth). */
const STORAGE_KEY = PARKING_STORAGE_KEY;

// ─── Types ────────────────────────────────────────────────────────────────────

type BBox4 = { south: number; west: number; north: number; east: number };

// ─── Module-level session caches ─────────────────────────────────────────────
// Survive component re-mounts within a single app session.

/** Every viewport rectangle successfully fetched from Overpass this session. */
const fetchedCoverage: ParkingCoverage[] = [];

/** Bounded parking objects keyed by id (live ones capped, see enforceMemoryLimit). */
const allParkings = new Map<string, OsmParking>();
const parkingUpdatedAt = new Map<string, number>();

/**
 * Ids in `allParkings` whose current version came from the bundled OSM
 * snapshot (not refreshed by live data since). They are never evicted, never
 * counted against MAX_MEMORY_PARKINGS and never persisted: the bundle can
 * always re-supply them. Invariant: a subset of `allParkings`' keys.
 */
const bundledIds = new Set<string>();

/**
 * Centre of the last viewport the map asked for. Eviction and persistence
 * keep the parkings nearest to it — what the user is looking at.
 */
let viewportAnchor: LatLng | null = null;

/**
 * Guards the one-time AsyncStorage load so it runs exactly once per JS
 * process lifetime, even if the hook mounts and unmounts multiple times.
 */
let storageLoaded = false;
let cacheGeneration = 0;

// ─── Spatial helpers ──────────────────────────────────────────────────────────

/**
 * Run work once the JS thread is idle (replaces the deprecated
 * InteractionManager.runAfterInteractions). Falls back to a short timeout.
 */
type IdleScheduler = (callback: () => void) => unknown;
function runWhenIdle(callback: () => void): void {
  const idle = (globalThis as { requestIdleCallback?: IdleScheduler }).requestIdleCallback;
  if (typeof idle === 'function') idle(callback);
  else setTimeout(callback, 50);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function bboxCentre(b: BBox4): LatLng {
  return { latitude: (b.north + b.south) / 2, longitude: (b.east + b.west) / 2 };
}

function regionToBBox(r: Region): BBox4 {
  return {
    south: r.latitude  - r.latitudeDelta  / 2,
    west:  r.longitude - r.longitudeDelta / 2,
    north: r.latitude  + r.latitudeDelta  / 2,
    east:  r.longitude + r.longitudeDelta / 2,
  };
}

// ─── Persistence helpers ──────────────────────────────────────────────────────

interface CacheMergeResult {
  added: number;
  changed: number;
  evicted: number;
  /** Items of THIS batch that had to be evicted (then its area is not fully cached). */
  evictedFromBatch: number;
}

function deleteCached(id: string): void {
  allParkings.delete(id);
  parkingUpdatedAt.delete(id);
  bundledIds.delete(id);
}

/**
 * Keep at most MAX_MEMORY_PARKINGS live parkings: the farthest from the
 * current view go first, never the batch just merged (`protectedIds`), never
 * bundled-snapshot parkings. Only coverage rectangles that contained an evicted
 * parking are forgotten — other areas stay "loaded".
 */
function enforceMemoryLimit(protectedIds: ReadonlySet<string>, fallbackAnchor: LatLng | null): Set<string> {
  if (allParkings.size - bundledIds.size <= MAX_MEMORY_PARKINGS) return new Set();
  const candidates: EvictionCandidate[] = [];
  for (const parking of allParkings.values()) {
    candidates.push({
      id: parking.id,
      position: parking.position,
      updatedAt: parkingUpdatedAt.get(parking.id) ?? 0,
      bundled: bundledIds.has(parking.id),
    });
  }
  const evict = planMemoryEviction(candidates, MAX_MEMORY_PARKINGS, viewportAnchor ?? fallbackAnchor, protectedIds);
  const removedPositions: LatLng[] = [];
  for (const id of evict) {
    const parking = allParkings.get(id);
    if (parking) removedPositions.push(parking.position);
    deleteCached(id);
  }
  fetchedCoverage.splice(0, fetchedCoverage.length, ...pruneCoverage(fetchedCoverage, removedPositions));
  return new Set(evict);
}

interface MergeOptions {
  updatedAt?: number;
  /** The items come from the bundled snapshot (re-mergeable, never evicted). */
  bundled?: boolean;
  /** Area the items were loaded for — eviction anchor before any viewport is known. */
  area?: BBox4;
  /** `items` is everything OpenStreetMap has in `area` (live and not cut off). */
  completeOsmArea?: boolean;
}

/** Upsert fresh provider data while preserving optional geometry already loaded. */
function mergeIntoCache(
  items: OsmParking[],
  options: MergeOptions = {},
): CacheMergeResult {
  const updatedAt = options.updatedAt ?? Date.now();
  let added = 0;
  let changed = 0;
  // The same physical parking can arrive from the server (uuid id + osmRef)
  // and from Overpass (OSM id). Keep the server version — it carries the
  // multi-source status — and never show both.
  const serverOsmRefs = new Set<string>();
  for (const cached of allParkings.values()) {
    if (cached.dataSource === 'backend' && cached.osmRef) serverOsmRefs.add(cached.osmRef);
  }
  for (const item of items) {
    if (item.dataSource === 'backend' && item.osmRef) {
      serverOsmRefs.add(item.osmRef);
      deleteCached(item.osmRef);
    }
  }
  const batchIds = new Set<string>();
  for (const incoming of items) {
    if (incoming.dataSource !== 'backend' && serverOsmRefs.has(incoming.id)) continue;
    const parking: OsmParking = { ...incoming, fetchedAt: incoming.fetchedAt ?? updatedAt };
    const existing = allParkings.get(parking.id);
    if (!existing) added++;
    allParkings.set(parking.id, mergeParking(existing, parking));
    parkingUpdatedAt.set(parking.id, updatedAt);
    if (options.bundled) bundledIds.add(parking.id);
    else bundledIds.delete(parking.id);
    batchIds.add(parking.id);
    changed++;
  }

  // One garage = one pin, also when its doors came with different areas.
  const loaded = options.completeOsmArea && options.area ? { area: options.area, ids: batchIds } : null;
  for (const id of redundantGarageDoorIds(allParkings.values(), loaded)) {
    deleteCached(id);
    batchIds.delete(id);
  }

  const evictedIds = enforceMemoryLimit(batchIds, options.area ? bboxCentre(options.area) : null);
  let evictedFromBatch = 0;
  for (const id of batchIds) if (evictedIds.has(id)) evictedFromBatch++;
  return { added, changed, evicted: evictedIds.size, evictedFromBatch };
}

function restoreCacheEntries(entries: ParkingCacheEntry[]): { restored: number; evicted: number } {
  let restored = 0;
  const restoredIds = new Set<string>();
  // The snapshot is only consulted when bundled items are cached (then it is
  // already loaded) — restoring never parses the bundle by itself.
  const snapshotGeneratedAtMs = bundledIds.size > 0 ? getBundledSnapshot()?.generatedAtMs ?? null : null;
  // Server records hide their plain OSM twins (e.g. merged from the bundle).
  const serverOsmRefs = new Set(osmTwinsReplacedBy(entries));
  for (const cached of allParkings.values()) {
    if (cached.dataSource === 'backend' && cached.osmRef) serverOsmRefs.add(cached.osmRef);
  }
  for (const osmId of serverOsmRefs) deleteCached(osmId);
  for (const entry of entries) {
    if (entry.parking.dataSource !== 'backend' && serverOsmRefs.has(entry.parking.id)) continue;
    const existing = allParkings.get(entry.parking.id);
    const state = existing
      ? { updatedAt: parkingUpdatedAt.get(entry.parking.id) ?? 0, bundled: bundledIds.has(entry.parking.id) }
      : null;
    if (!restoredEntryWins(state, entry, snapshotGeneratedAtMs)) continue;
    // Restored records keep their ORIGINAL fetch time, so stale data ages honestly.
    allParkings.set(entry.parking.id, mergeParking(existing, { ...entry.parking, fetchedAt: entry.parking.fetchedAt ?? entry.updatedAt }));
    parkingUpdatedAt.set(entry.parking.id, entry.updatedAt);
    bundledIds.delete(entry.parking.id);
    restoredIds.add(entry.parking.id);
    restored++;
  }
  // Data loaded during this session is newer than the restored snapshot; the
  // restored records are the first to go if the cap is ever reached.
  const sessionIds = new Set<string>();
  for (const id of allParkings.keys()) if (!restoredIds.has(id)) sessionIds.add(id);
  return { restored, evicted: enforceMemoryLimit(sessionIds, null).size };
}

/** Live parkings to persist (bundled ones ship with the app). */
function persistableEntries(): ParkingCacheEntry[] {
  const entries: ParkingCacheEntry[] = [];
  for (const parking of allParkings.values()) {
    if (bundledIds.has(parking.id)) continue;
    entries.push({ parking, updatedAt: parkingUpdatedAt.get(parking.id) ?? Date.now() });
  }
  return entries;
}

// `JSON.stringify` over the whole cache (now including full zone polygon
// rings) plus the AsyncStorage write are heavy, main-thread-blocking work.
// Calling this straight from every merge — which now happens far more often
// thanks to the driver-position auto-load — meant back-to-back multi-hundred-
// ms freezes that compounded into the app feeling like it hung/crashed.
// Debouncing collapses any burst of merges into a single write of the final
// state once things settle, instead of repeating the same heavy snapshot
// write over and over for each intermediate step.
const PERSIST_DEBOUNCE_MS = 2_000;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

/** Debounced, fire-and-forget: persist the current allParkings snapshot. */
function persistCache(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const encoded = encodeParkingCache(
      { entries: persistableEntries(), coverage: [...fetchedCoverage] },
      Date.now(),
      viewportAnchor,
    );
    AsyncStorage.setItem(
      STORAGE_KEY,
      encoded,
    ).catch(err => console.warn('[useMapParkings] storage write:', err));
  }, PERSIST_DEBOUNCE_MS);
}

/** Street parking mapped on a road way is drawn as kerb lines, not an area. */
function withNormalizedGeometry(parking: OsmParking): OsmParking {
  if (!parking.polygon && !parking.polyline) return parking;
  return { ...parking, ...normalizeGeometryForParkingTags(parking.tags, parking.polygon, parking.polyline) };
}

// Mounted hook instances re-read the cache when another caller fills it.
const cacheListeners = new Set<() => void>();
function notifyCacheChanged(): void {
  cacheListeners.forEach((listener) => listener());
}

function recordCoverage(bounds: BBox4, geometry: boolean): void {
  fetchedCoverage.splice(
    0,
    fetchedCoverage.length,
    ...compactCoverage([...fetchedCoverage, { bounds, fetchedAt: Date.now(), ...(geometry ? { geometry: true } : {}) }]),
  );
}

interface BundledMerge {
  changed: number;
  /** The snapshot fully covers the area (a live failure is then not an error). */
  covers: boolean;
  generatedAtMs: number;
}

/**
 * Put the bundled OpenStreetMap snapshot's parkings for `bbox` into the cache
 * — instantly, before (and regardless of) the live request. Older snapshot
 * data never overwrites newer live data; it only adds what is missing.
 */
function mergeBundledArea(bbox: BBox4): BundledMerge | null {
  const snapshot = getBundledSnapshot();
  if (!snapshot) return null;
  const { items, covers } = snapshotParkingsIn(snapshot, bbox);
  const plan = planSnapshotMerge((id) => allParkings.get(id), items, snapshot.generatedAtMs);
  for (const item of plan.fillGeometry) {
    const existing = allParkings.get(item.id);
    if (!existing) continue;
    allParkings.set(item.id, {
      ...existing,
      ...normalizeGeometryForParkingTags(existing.tags, item.polygon, item.polyline),
    });
  }
  // Bundled items carry the SNAPSHOT's date (not "now"), so live data — also a
  // persisted record restored later — is always newer than them.
  const merged = plan.add.length > 0
    ? mergeIntoCache(plan.add.map(withNormalizedGeometry), {
      bundled: true, area: bbox, updatedAt: snapshot.generatedAtMs,
    })
    : null;
  // Count only what really changed (in API mode most snapshot items are server
  // twins and are skipped) — no needless re-render / persist.
  return {
    changed: (merged?.changed ?? 0) + plan.fillGeometry.length,
    covers,
    generatedAtMs: snapshot.generatedAtMs,
  };
}

function snapshotNotice(generatedAtMs: number): string {
  const date = formatDay(new Date(generatedAtMs).toISOString().slice(0, 10));
  return t('Saved map data from {date} — live update unavailable.', { date });
}

function cachedIn(bbox: BBox4): OsmParking[] {
  return Array.from(allParkings.values()).filter((p) =>
    p.position.latitude  >= bbox.south && p.position.latitude  <= bbox.north &&
    p.position.longitude >= bbox.west  && p.position.longitude <= bbox.east);
}

/**
 * Load an area (with zone geometry) straight into the shared map cache and
 * return its parkings. Used by the trip assistant to warm up the destination:
 * ONE request feeds both the map zones and the parking suggestions.
 */
export async function loadAreaIntoCache(bbox: BBox, signal?: AbortSignal): Promise<OsmParking[]> {
  const generation = cacheGeneration;
  const bundled = mergeBundledArea(bbox);
  if (bundled && bundled.changed > 0) {
    persistCache();
    notifyCacheChanged();
  }
  let result;
  try {
    result = await defaultParkingDataProvider.loadViewport(bbox, signal, { withGeometry: true });
  } catch (error) {
    // Live servers unreachable: the shipped snapshot still answers.
    if (bundled?.covers && !signal?.aborted && generation === cacheGeneration) return cachedIn(bbox);
    throw error;
  }
  if (signal?.aborted || generation !== cacheGeneration) return [];
  const validated = validateParkingArray(result.items as unknown);
  const items = validated.items.map(withNormalizedGeometry);
  const merged = mergeIntoCache(items, {
    area: bbox, completeOsmArea: result.origin === 'osm' && !result.truncated,
  });
  const preferredOrigin = !freeParkApi.configured || result.origin === 'backend';
  if (merged.evictedFromBatch === 0 && preferredOrigin && !result.truncated) recordCoverage(bbox, true);
  persistCache();
  notifyCacheChanged();
  return items;
}

/** Snapshot of every cached parking (used by trip recommendations offline). */
export function getCachedParkings(): OsmParking[] {
  return Array.from(allParkings.values());
}

/** One cached parking by id (used by the details screen). */
export function getCachedParking(id: string): OsmParking | null {
  return allParkings.get(id) ?? null;
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

export const useMapParkings = () => {
  // Pre-populate from the in-memory cache on every mount (instant if warm).
  const [parkings, setParkings] = useState<OsmParking[]>(() =>
    Array.from(allParkings.values()),
  );
  const [loading, setLoading] = useState(false);
  const [zoneGeometryLoading, setZoneGeometryLoading] = useState(false);
  // Surfaces a fetch failure to the UI. Previously a failed/rate-limited
  // region fetch only logged a console.warn — "Search this area" would just
  // go quiet with no new markers and no feedback, indistinguishable from "we
  // searched and there's genuinely nothing here".
  const [fetchError, setFetchError] = useState<string | null>(null);
  // Non-fatal notice about the data shown (fallback to OSM, truncated results).
  const [dataNotice, setDataNotice] = useState<string | null>(null);

  const abortCtrl     = useRef<AbortController | null>(null);
  const cooldownUntil = useRef<number>(0);

  // Batched on-demand geometry for zones visible at close zoom — independent
  // debounce/abort/dedupe so it never interferes with the region-fetch above.
  const geometryTimer     = useRef<ReturnType<typeof setTimeout> | null>(null);
  const geometryAbortCtrl = useRef<AbortController | null>(null);
  const geometryRequested = useRef<Set<string>>(new Set());

  // ── AsyncStorage hydration ─────────────────────────────────────────────────
  // Runs once per JS process (storageLoaded flag).  Loads the persisted
  // snapshot into allParkings so the user sees all previously discovered
  // parkings the instant the map mounts, before any network request fires.
  useEffect(() => {
    if (storageLoaded) return;
    storageLoaded = true;
    const generation = cacheGeneration;

    AsyncStorage.getItem(STORAGE_KEY)
      .then(raw => {
        if (generation !== cacheGeneration) return;
        const decoded = decodeParkingCache(raw);
        // Coverage first: if restoring ever has to evict, it forgets exactly
        // the rectangles that held an evicted parking (enforceMemoryLimit).
        fetchedCoverage.splice(
          0,
          fetchedCoverage.length,
          ...compactCoverage([...fetchedCoverage, ...decoded.snapshot.coverage]),
        );
        const { restored } = restoreCacheEntries(decoded.snapshot.entries);
        if (restored > 0) {
          // Defer the initial render of persisted markers until after any
          // in-progress gesture so the first map interaction never hiccups.
          runWhenIdle(() => {
            if (generation === cacheGeneration) {
              setParkings(Array.from(allParkings.values()));
            }
          });
          console.log(`[useMapParkings] hydrated ${restored} spots from AsyncStorage`);
        }

        if (decoded.corrupt || decoded.needsRewrite) {
          return AsyncStorage.setItem(
            STORAGE_KEY,
            encodeParkingCache(
              { entries: persistableEntries(), coverage: [...fetchedCoverage] },
              Date.now(),
              viewportAnchor,
            ),
          );
        }
      })
      .catch(err => console.warn('[useMapParkings] storage read:', err));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Cache-clear reset registration ─────────────────────────────────────────
  // When the persistent parking cache is cleared, also drop the in-memory
  // session caches and empty the rendered set — leaving the map in a clean,
  // valid state. Navigation state lives elsewhere and is untouched.
  useEffect(() => {
    const onCacheChanged = () => setParkings(Array.from(allParkings.values()));
    cacheListeners.add(onCacheChanged);
    const unregister = registerParkingCacheReset(() => {
      if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
      cacheGeneration++;
      if (geometryTimer.current) clearTimeout(geometryTimer.current);
      abortCtrl.current?.abort();
      geometryAbortCtrl.current?.abort();
      geometryRequested.current.clear();
      allParkings.clear();
      parkingUpdatedAt.clear();
      bundledIds.clear();
      viewportAnchor = null;
      fetchedCoverage.length = 0;
      storageLoaded = false;
      setParkings([]);
      setLoading(false);
      setZoneGeometryLoading(false);
      setFetchError(null);
    });
    return () => {
      cacheListeners.delete(onCacheChanged);
      unregister();
    };
  }, []);

  // ── Region fetch ──────────────────────────────────────────────────────────
  useEffect(() => () => {
    if (geometryTimer.current) clearTimeout(geometryTimer.current);
    abortCtrl.current?.abort();
    geometryAbortCtrl.current?.abort();
  }, []);

  // Runs synchronously up through the guard checks and flips `loading` on the
  // SAME tick as the call — previously the entire function body (including
  // setLoading(true)) sat behind a 500 ms debounce, so the "Search this area"
  // button visibly did nothing for half a second after every tap. That delay
  // was carried over from an earlier pan-triggered auto-fetch design; this is
  // now the ONLY caller (a single explicit button press — see
  // MapScreen.handleSearchParking), and its own `disabled={loading}` already
  // prevents a rapid double-tap from firing a second request, so nothing here
  // still needs debouncing.
  // `wantGeometry: false` ("P markers" display) keeps the request light: no
  // zone shapes are drawn, so none are downloaded.
  const loadForRegion = useCallback((region: Region, wantGeometry = true) => {
    // ── 1. Zoom guard ──────────────────────────────────────────────────────
    if (deltaToZoom(region.latitudeDelta) < MIN_ZOOM) {
      console.log(
        `[useMapParkings] zoom ${deltaToZoom(region.latitudeDelta)} < ${MIN_ZOOM} — skipping`,
      );
      return;
    }

    // ── 2. Cooldown guard ──────────────────────────────────────────────────
    if (Date.now() < cooldownUntil.current) return;

    const newBox = regionToBBox(region);
    // The view the user asked for: eviction / persistence keep what is near it.
    viewportAnchor = bboxCentre(newBox);
    // Shipped OpenStreetMap snapshot first: zones show at once, even offline.
    const bundled = mergeBundledArea(newBox);
    if (bundled && bundled.changed > 0) {
      setParkings(Array.from(allParkings.values()));
      persistCache();
    }
    // Street-level searches fetch zone geometry in the same request; an area
    // covered earlier WITHOUT geometry does not count as covered for them.
    const withGeometry = wantGeometry && zoomFromDelta(region.latitudeDelta) >= ZONE_GEOMETRY_SEARCH_MIN_ZOOM;
    const relevantCoverage = withGeometry ? fetchedCoverage.filter((c) => c.geometry === true) : fetchedCoverage;

    // ── 3. Containment check (fast path) ───────────────────────────────────
    if (isExactlyContainedInAny(newBox, relevantCoverage)) {
      console.log('[useMapParkings] viewport fully contained in session cache — skipping');
      return;
    }

    // ── 4. Exact-union coverage check ───────────────────────────────────────
    // Small overlaps must not hide most of a newly searched viewport.
    const fraction = exactCoveredFraction(newBox, relevantCoverage);
    if (fraction >= COVERAGE_THRESHOLD) {
      console.log(
        `[useMapParkings] ${(fraction * 100).toFixed(0)}% of viewport in session cache — skipping`,
      );
      return;
    }

    // ── 5. Cancel any in-flight request ─────────────────────────────────────
    abortCtrl.current?.abort();
    const ctrl = new AbortController();
    abortCtrl.current = ctrl;
    const generation = cacheGeneration;

    // ── 6. Fetch ─────────────────────────────────────────────────────────────
    const { south, west, north, east } = newBox;
    console.log(
      `[useMapParkings] fetching (${(fraction * 100).toFixed(0)}% cached) ` +
      `S=${south.toFixed(4)} W=${west.toFixed(4)} N=${north.toFixed(4)} E=${east.toFixed(4)}`,
    );

    setLoading(true);
    setFetchError(null);
    (async () => {
      try {
        // Sourced through the ParkingDataProvider seam (Overpass today, a cached
        // backend tomorrow) — see services/parking/parkingDataProvider.ts.
        const result = await defaultParkingDataProvider.loadViewport(
          { south, west, north, east }, ctrl.signal, { withGeometry },
        );
        if (ctrl.signal.aborted || generation !== cacheGeneration) return;
        setDataNotice(result.notice);

        const validated = validateParkingArray(result.items as unknown);
        if (!validated.validContainer || validated.dropped > 0) {
          throw new Error('Parking provider returned invalid data');
        }
        console.log(`[useMapParkings] received ${validated.items.length} elements from API`);

        const merged = mergeIntoCache(validated.items.map(withNormalizedGeometry), {
          area: newBox, completeOsmArea: result.origin === 'osm' && !result.truncated,
        });
        console.log(
          `[useMapParkings] +${merged.added} new, ${merged.changed} refreshed` +
          `  |  ${allParkings.size} total in session cache`,
        );

        // Fresh provider objects replace stale tags/positions while retaining
        // geometry loaded separately for the same OSM id.
        // A fallback (server down) result must not mark the area as covered:
        // the next search should try the server again.
        const preferredOrigin = !freeParkApi.configured || result.origin === 'backend';
        if (merged.evictedFromBatch === 0 && preferredOrigin && !result.truncated) {
          recordCoverage(newBox, withGeometry);
        }

        if (merged.changed > 0) {
          setParkings(Array.from(allParkings.values()));
        }
        persistCache();

      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'AbortError') return;
        if (ctrl.signal.aborted || generation !== cacheGeneration) return;

        if (bundled?.covers) {
          // The snapshot is on the map already: say how old it is, no error.
          console.warn('[useMapParkings] live update failed; showing bundled snapshot:', err);
          setDataNotice(snapshotNotice(bundled.generatedAtMs));
          if (err instanceof Error && err.message.includes('HTTP 429')) cooldownUntil.current = Date.now() + COOLDOWN_MS;
        } else if (err instanceof Error && err.message.includes('HTTP 429')) {
          cooldownUntil.current = Date.now() + COOLDOWN_MS;
          console.warn('[useMapParkings] 429 rate-limited — pausing 5 s');
          setFetchError(t('Parking data server is busy — try again in a few seconds.'));
        } else if (err instanceof Error && err.name === 'OverpassUnavailableError') {
          // No public OSM server answered; cached parkings stay on the map.
          console.warn('[useMapParkings] OpenStreetMap servers unavailable:', err.message);
          setFetchError(err.message);
        } else {
          console.warn('[useMapParkings] fetch error:', err);
          setFetchError(err instanceof Error && err.name === 'ApiError'
            ? err.message
            : t('Could not load parking data. Check your connection and try again.'));
        }

      } finally {
        if (abortCtrl.current === ctrl) setLoading(false);
      }
    })();
  }, []);

  /**
   * Zoomed-out views: show the parkings that ship with the app, no request.
   * Returns false where the bundle has none (the map must then not claim that
   * the area was searched).
   */
  const showStoredForRegion = useCallback((region: Region): boolean => {
    const bbox = regionToBBox(region);
    const snapshot = getBundledSnapshot();
    if (!snapshot || snapshotParkingsIn(snapshot, bbox).items.length === 0) return false;
    const merged = mergeBundledArea(bbox);
    if (merged && merged.changed > 0) setParkings(Array.from(allParkings.values()));
    return true;
  }, []);

  // ── On-demand zone geometry (batched) ─────────────────────────────────────
  // MapScreen calls this with the ids of the zones currently on screen once
  // the camera is close enough to show outlines. Debounced so rapid pans only
  // produce one request, deduped against ids already requested or already
  // carrying geometry, and capped per-batch to keep each query small and fast.
  const loadZoneGeometry = useCallback((ids: string[]) => {
    // Geometry is fetched by OSM element id; server parkings already carry
    // their geometry, and nodes are single points with nothing to fetch.
    const osmIdByParkingId = new Map<string, string>();
    const pending = ids
      .filter(id => {
        if (geometryRequested.current.has(id)) return false;
        const p = allParkings.get(id);
        if (!p || p.polygon || p.polyline) return false;
        const osmId = osmElementIdOf(p);
        if (!osmId || osmId.startsWith('n')) return false;
        osmIdByParkingId.set(id, osmId);
        return true;
      })
      .slice(0, GEOMETRY_BATCH_LIMIT);

    if (pending.length === 0) return;

    if (geometryTimer.current) clearTimeout(geometryTimer.current);
    geometryTimer.current = setTimeout(async () => {
      pending.forEach(id => geometryRequested.current.add(id));

      geometryAbortCtrl.current?.abort();
      const ctrl = new AbortController();
      geometryAbortCtrl.current = ctrl;
      const generation = cacheGeneration;
      setZoneGeometryLoading(true);

      try {
        const byOsmId = await fetchParkingGeometryBatch(
          pending.map(id => osmIdByParkingId.get(id) ?? id),
          ctrl.signal,
        );
        const results = new Map<string, GeometryResult>();
        for (const id of pending) {
          const geometry = byOsmId.get(osmIdByParkingId.get(id) ?? id);
          if (geometry) results.set(id, geometry);
        }
        if (ctrl.signal.aborted || generation !== cacheGeneration) return;
        if (results.size === 0) {
          pending.forEach(id => geometryRequested.current.delete(id));
          return;
        }

        let changed = false;
        for (const [id, geom] of results) {
          const existing = allParkings.get(id);
          if (existing && (geom.polygon || geom.polyline)) {
            const normalized = normalizeGeometryForParkingTags(
              existing.tags,
              geom.polygon,
              geom.polyline,
            );
            allParkings.set(id, { ...existing, ...normalized });
            parkingUpdatedAt.set(id, Date.now());
            changed = true;
          } else {
            geometryRequested.current.delete(id);
          }
        }
        pending.forEach((id) => {
          if (!results.has(id)) geometryRequested.current.delete(id);
        });
        if (changed) {
          setParkings(Array.from(allParkings.values()));
          persistCache();
        }
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'AbortError') {
          pending.forEach(id => geometryRequested.current.delete(id));
          return;
        }
        // Zone geometry is an optional enhancement (outline polygons). When the
        // geo mirrors are unreachable the markers still work — so fail quietly
        // and let the requested ids retry on a later pass, no error spam.
        pending.forEach(id => geometryRequested.current.delete(id));
      } finally {
        if (geometryAbortCtrl.current === ctrl) setZoneGeometryLoading(false);
      }
    }, GEOMETRY_DEBOUNCE_MS);
  }, []);

  return {
    parkings, loading, zoneGeometryLoading, fetchError, dataNotice, loadForRegion, showStoredForRegion, loadZoneGeometry,
  };
};

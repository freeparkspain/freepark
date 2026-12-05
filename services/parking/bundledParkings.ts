import { BBox, OsmParking } from '../../types/parking';
import { parseOverpassData } from '../overpassService';
import { coveredFraction } from '../cache/parkingCacheModel';

// ─── Bundled OpenStreetMap snapshot ───────────────────────────────────────────
// The app ships the city's OSM parkings WITH their zone shapes
// (data/osm/<city>-parking.json, built by scripts/buildParkingSnapshot.ts).
// They are shown at once — zones appear even offline or while the public
// Overpass servers are slow — and live data (Overpass / FreePark API) replaces
// them as it arrives. Every item keeps the snapshot's date as `fetchedAt`, so
// its age is shown honestly. Data: © OpenStreetMap contributors, ODbL 1.0.

export interface ParkingSnapshotFile {
  version:     number;
  city:        string;
  generatedAt: string;
  source:      string;
  licence:     string;
  /** Areas the snapshot fully covers (tiles that downloaded). */
  tiles:       BBox[];
  elements:    unknown[];
}

export interface BundledSnapshot {
  generatedAtMs: number;
  tiles:         BBox[];
  parkings:      OsmParking[];
}

/** A viewport counts as covered by the snapshot from this fraction. */
export const SNAPSHOT_COVERAGE_THRESHOLD = 0.9;

function isBBox(value: unknown): value is BBox {
  if (!value || typeof value !== 'object') return false;
  const b = value as Record<string, unknown>;
  return ['south', 'west', 'north', 'east'].every((k) => typeof b[k] === 'number' && Number.isFinite(b[k]))
    && (b.north as number) > (b.south as number) && (b.east as number) > (b.west as number);
}

/** Validate and parse a snapshot file; null when it is unusable. */
export function parseParkingSnapshot(file: unknown): BundledSnapshot | null {
  if (!file || typeof file !== 'object') return null;
  const f = file as Partial<ParkingSnapshotFile>;
  const generatedAtMs = typeof f.generatedAt === 'string' ? Date.parse(f.generatedAt) : NaN;
  if (f.version !== 1 || !Number.isFinite(generatedAtMs) || !Array.isArray(f.tiles) || !Array.isArray(f.elements)) {
    return null;
  }
  const tiles = f.tiles.filter(isBBox);
  if (tiles.length === 0) return null;
  // The SAME parser as live Overpass responses (geometry, street sides, tags).
  const parkings = parseOverpassData({ elements: f.elements })
    .map((parking) => ({ ...parking, fetchedAt: generatedAtMs }));
  return { generatedAtMs, tiles, parkings };
}

/** Snapshot parkings inside `bbox`, and whether the snapshot covers it. */
export function snapshotParkingsIn(
  snapshot: BundledSnapshot,
  bbox: BBox,
): { items: OsmParking[]; covers: boolean } {
  const items = snapshot.parkings.filter((p) =>
    p.position.latitude  >= bbox.south && p.position.latitude  <= bbox.north &&
    p.position.longitude >= bbox.west  && p.position.longitude <= bbox.east);
  const fraction = coveredFraction(bbox, snapshot.tiles.map((bounds) => ({ bounds, fetchedAt: snapshot.generatedAtMs })));
  return { items, covers: fraction >= SNAPSHOT_COVERAGE_THRESHOLD };
}

/**
 * What to take from the snapshot given what is already cached: the snapshot
 * never overwrites newer (live) data — it only adds missing parkings and
 * fills in missing shapes.
 */
export function planSnapshotMerge(
  existingById: (id: string) => OsmParking | undefined,
  items: OsmParking[],
  generatedAtMs: number,
): { add: OsmParking[]; fillGeometry: OsmParking[] } {
  const add: OsmParking[] = [];
  const fillGeometry: OsmParking[] = [];
  for (const item of items) {
    const existing = existingById(item.id);
    if (!existing || (existing.fetchedAt ?? 0) < generatedAtMs) {
      add.push(item);
    } else if (!existing.polygon && !existing.polyline && (item.polygon || item.polyline)) {
      fillGeometry.push(item);
    }
  }
  return { add, fillGeometry };
}

// ── The shipped file ─────────────────────────────────────────────────────────
// Required lazily (first viewport load), parsed once per app run.

let loaded = false;
let bundled: BundledSnapshot | null = null;

export function getBundledSnapshot(): BundledSnapshot | null {
  if (loaded) return bundled;
  loaded = true;
  try {
    const file: unknown = require('../../data/osm/malaga-parking.json');
    bundled = parseParkingSnapshot(file);
  } catch (error) {
    console.warn('[bundledParkings] snapshot unavailable:', error);
    bundled = null;
  }
  return bundled;
}

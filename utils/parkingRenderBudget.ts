import { BBox, LatLng, OsmParking } from '../types/parking';
import { OVERLAYS_PER_LINE } from '../constants/parkingLod';
import { expandStreetParkingSides } from './parkingGeometry';

// ─── Viewport selection under a render budget (pure) ─────────────────────────
// ParkingLayer mounts one native map object per parking. This picks WHICH
// parkings to mount for the current viewport:
//   1. only parkings whose shape (or point) intersects the viewport + margin;
//   2. when that exceeds the budget, parkings inside the STRICT viewport come
//      first (nearest the centre first), then the margin ring — so the cap
//      only ever trims what is off-screen in normal use;
//   3. the number of in-view parkings that still did not fit is reported, so
//      the UI can say "zoom in" instead of failing silently.
// The selected items are returned in INPUT order (not priority order): a
// stable order keeps React from moving native overlays around on every pan.

export interface ViewportSelection {
  items: OsmParking[];
  /** Parkings inside the strict viewport that did not fit in the budget. */
  hiddenInView: number;
}

export interface ViewportSelectionOptions {
  /** Margin added on each side, as a fraction of the viewport span. */
  padRatio: number;
  /** Maximum total cost of the parkings returned (see `costOf`). */
  budget: number;
  /** Native map objects a parking costs (default 1 — one marker / shape). */
  costOf?: (parking: OsmParking) => number;
  /** Extent used for the viewport test (default: shape bounds). */
  extentOf?: (parking: OsmParking) => BBox;
}

export function padBBox(bounds: BBox, ratio: number): BBox {
  const latPad = (bounds.north - bounds.south) * ratio;
  const lonPad = (bounds.east - bounds.west) * ratio;
  return {
    south: bounds.south - latPad,
    west:  bounds.west  - lonPad,
    north: bounds.north + latPad,
    east:  bounds.east  + lonPad,
  };
}

export function bboxIntersects(a: BBox, b: BBox): boolean {
  return a.south <= b.north && a.north >= b.south && a.west <= b.east && a.east >= b.west;
}

/** A parking as a point (markers / dots are drawn at `position`). */
export function pointExtent(parking: OsmParking): BBox {
  const { latitude, longitude } = parking.position;
  return { south: latitude, west: longitude, north: latitude, east: longitude };
}

// Keyed by the parking object: the cache swaps the object whenever its
// position or geometry changes, so a cached extent can never be stale.
const extentCache = new WeakMap<OsmParking, BBox>();

function extendWith(extent: BBox, points: readonly LatLng[] | null): void {
  if (!points) return;
  for (const point of points) {
    if (!Number.isFinite(point.latitude) || !Number.isFinite(point.longitude)) continue;
    if (point.latitude  < extent.south) extent.south = point.latitude;
    if (point.latitude  > extent.north) extent.north = point.latitude;
    if (point.longitude < extent.west)  extent.west  = point.longitude;
    if (point.longitude > extent.east)  extent.east  = point.longitude;
  }
}

/**
 * Bounds of everything drawn for a parking (position + zone ring / kerb line),
 * so a long street line crossing the screen is drawn even when its centre
 * point lies outside the view. Street-side offsets (a few metres) are far
 * below the viewport margin and are ignored.
 */
export function parkingExtent(parking: OsmParking): BBox {
  const cached = extentCache.get(parking);
  if (cached) return cached;
  const extent = pointExtent(parking);
  extendWith(extent, parking.polygon);
  extendWith(extent, parking.polyline);
  extentCache.set(parking, extent);
  return extent;
}

export function selectParkingsForViewport(
  parkings: readonly OsmParking[],
  viewport: BBox,
  options: ViewportSelectionOptions,
): ViewportSelection {
  const extentOf = options.extentOf ?? parkingExtent;
  const budget = Math.max(0, Math.floor(options.budget));
  const padded = padBBox(viewport, options.padRatio);

  const candidates: OsmParking[] = [];
  const strict = new Set<OsmParking>();
  for (const parking of parkings) {
    const extent = extentOf(parking);
    if (!bboxIntersects(extent, padded)) continue;
    candidates.push(parking);
    if (bboxIntersects(extent, viewport)) strict.add(parking);
  }
  const costOf = options.costOf ?? unitCost;
  let totalCost = 0;
  for (const parking of candidates) totalCost += costOf(parking);
  if (totalCost <= budget) return { items: candidates, hiddenInView: 0 };

  // Over budget: strict viewport first, nearest the centre first. Longitude is
  // scaled by cos(latitude) so "nearest" means metres, not degrees.
  const centreLat = (viewport.north + viewport.south) / 2;
  const centreLon = (viewport.east + viewport.west) / 2;
  const lonScale = Math.cos((centreLat * Math.PI) / 180);
  const distance = (parking: OsmParking): number => {
    const dLat = parking.position.latitude - centreLat;
    const dLon = (parking.position.longitude - centreLon) * lonScale;
    return dLat * dLat + dLon * dLon;
  };
  const ranked = candidates
    .map((parking) => ({ parking, inView: strict.has(parking), distance: distance(parking) }))
    .sort((a, b) => (a.inView === b.inView ? a.distance - b.distance : a.inView ? -1 : 1));

  // Nearest first until the budget is spent (stop at the first that does not
  // fit, so what is drawn is always the area around the centre).
  const keep = new Set<OsmParking>();
  let used = 0;
  for (const { parking } of ranked) {
    const cost = costOf(parking);
    if (used + cost > budget) break;
    used += cost;
    keep.add(parking);
  }

  let hiddenInView = 0;
  for (const parking of strict) if (!keep.has(parking)) hiddenInView += 1;
  return {
    items: candidates.filter((parking) => keep.has(parking)),
    hiddenInView,
  };
}

function unitCost(): number {
  return 1;
}

/**
 * Native map overlays ZoneOutline mounts for a parking with a shape — the real
 * render cost (many zones are kerb lines, drawn as 2 polylines per side):
 *   - an area drawn as a zone: 1 polygon;
 *   - a line (street side, open way, or a car park as "Lines"): OVERLAYS_PER_LINE
 *     per side; a street with parking on both sides: 2 sides.
 * An upper bound: a too-small shape that ends up as a dot costs less.
 */
export function zoneOverlayCost(parking: OsmParking, shape: 'area' | 'line'): number {
  const { tags, polygon, polyline } = parking;
  if (tags.__parking_geometry === 'street') {
    if (!polygon && !polyline) return 1;
    return OVERLAYS_PER_LINE * Math.max(1, expandStreetParkingSides(tags).length);
  }
  if (polygon) return shape === 'area' ? 1 : OVERLAYS_PER_LINE;
  return polyline ? OVERLAYS_PER_LINE : 1;
}

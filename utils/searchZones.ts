// ─── Searched map areas (pure) ────────────────────────────────────────────────
// Parkings are drawn only inside areas the user (or auto-search) searched. The
// list is bounded, but an area is NEVER forgotten: over the cap, the two zones
// whose merged box grows least are merged into one box that covers both, so a
// parking that was shown stays shown however many searches follow.

import { BBox, LatLng } from '../types/parking';

/** True when `inner` lies fully within `outer`. */
export function bboxContains(outer: BBox, inner: BBox): boolean {
  return (
    inner.south >= outer.south && inner.north <= outer.north &&
    inner.west  >= outer.west  && inner.east  <= outer.east
  );
}

function bboxUnion(a: BBox, b: BBox): BBox {
  return {
    south: Math.min(a.south, b.south),
    west:  Math.min(a.west, b.west),
    north: Math.max(a.north, b.north),
    east:  Math.max(a.east, b.east),
  };
}

function bboxArea(b: BBox): number {
  return Math.max(0, b.north - b.south) * Math.max(0, b.east - b.west);
}

/** Merges the pair whose union adds the least area; returns a shorter list. */
function mergeClosestPair(zones: readonly BBox[]): BBox[] {
  let best: { i: number; j: number; union: BBox; growth: number } | null = null;
  for (let i = 0; i < zones.length; i++) {
    for (let j = i + 1; j < zones.length; j++) {
      const union = bboxUnion(zones[i], zones[j]);
      const growth = bboxArea(union) - bboxArea(zones[i]) - bboxArea(zones[j]);
      if (!best || growth < best.growth) best = { i, j, union, growth };
    }
  }
  if (!best) return [...zones];
  const { i, j, union } = best;
  // A merged box may now contain other zones: drop those as well.
  return [...zones.filter((z, k) => k !== i && k !== j && !bboxContains(union, z)), union];
}

/**
 * The zones after searching `next`: unchanged if already covered, zones that
 * `next` covers are dropped, and above `maxZones` zones are merged (never
 * dropped). Every point inside an earlier zone stays inside the result.
 */
export function addSearchZone(zones: readonly BBox[], next: BBox, maxZones: number): BBox[] {
  if (zones.some((z) => bboxContains(z, next))) return [...zones];
  let result = [...zones.filter((z) => !bboxContains(next, z)), next];
  while (result.length > Math.max(1, maxZones)) result = mergeClosestPair(result);
  return result;
}

export function pointInZones(point: LatLng, zones: readonly BBox[]): boolean {
  return zones.some((b) =>
    point.latitude  >= b.south && point.latitude  <= b.north &&
    point.longitude >= b.west  && point.longitude <= b.east);
}

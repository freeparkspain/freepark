import { LatLng } from '../../types/parking';
import { haversineDistance } from '../../utils/geo';
import { projectOnPathWindow } from '../geometry';
import { positionAtDistance, RouteIndex } from './routeMatcher';
import { isValidCoordinate } from './routeValidator';

// ─── Route progress splitting (pure) ──────────────────────────────────────────
// Splits the route into "completed" (behind the arrow) and "remaining" (ahead)
// at the matched position, WITHOUT mutating the source array and without
// scanning/allocating more than a couple of slices.

export interface RouteSplit {
  completed: LatLng[];
  remaining: LatLng[];
}

export interface MatchPoint {
  segmentIndex: number;
  position:     LatLng;
}

/**
 * @param coords full route polyline (already sanitized)
 * @param match  the arrow's matched position + owning segment (null before the
 *               first fix → everything is "remaining")
 */
export function splitRouteByProgress(coords: LatLng[], match: MatchPoint | null): RouteSplit {
  if (coords.length < 2) {
    return { completed: [], remaining: coords.slice() };
  }
  if (!match || !isValidCoordinate(match.position)) {
    return { completed: [], remaining: coords };
  }

  const seg = Math.max(0, Math.min(match.segmentIndex, coords.length - 2));
  const p = match.position;

  // completed = vertices up to and including segment start, then the split point.
  const completed = coords.slice(0, seg + 1);
  completed.push(p);

  // remaining = split point, then the rest of the route.
  const remaining = coords.slice(seg + 1);
  remaining.unshift(p);

  return { completed, remaining };
}

// ─── Progress-based split (no dependency on where the arrow is DRAWN) ─────────
// The arrow may be drawn at the raw GPS position (off-route / wrong-way), but
// the route is always cut at the car's along-route PROGRESS, on the line.

/**
 * Split at `progressMeters` along the route (null → nothing travelled).
 * `completed` ends and `remaining` starts exactly at the on-route cut point.
 */
export function splitRouteAtProgress(index: RouteIndex, progressMeters: number | null): RouteSplit {
  const { coords } = index;
  if (coords.length < 2 || progressMeters === null || !Number.isFinite(progressMeters) || progressMeters <= 0) {
    return { completed: [], remaining: coords };
  }
  const cut = positionAtDistance(index, progressMeters);
  return splitRouteByProgress(coords, { segmentIndex: cut.segmentIndex, position: cut.position });
}

/**
 * Progress rounded DOWN to `stepMeters` — the drawn line is re-cut only when
 * the car crosses a step, so a car standing still (GPS still ticking at 1 Hz)
 * causes no native polyline updates, and the cut never lies ahead of the car.
 */
export function quantizeRouteProgress(progressMeters: number | null, stepMeters: number): number | null {
  if (progressMeters === null || !Number.isFinite(progressMeters) || progressMeters <= 0) return null;
  if (!(stepMeters > 0)) return progressMeters;
  return Math.floor(progressMeters / stepMeters) * stepMeters;
}

/** Length of a polyline (metres). */
export function polylineLengthMeters(points: LatLng[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += haversineDistance(points[i - 1], points[i]);
  return total;
}

export interface TrimWindowConfig {
  searchWindowMeters:   number;
  lengthToleranceRatio: number;
  /** See PROGRESS_CONTINUITY_WEIGHT. */
  continuityWeight:     number;
}

/**
 * The part of the (simplified) RENDER line ahead of the car — what is drawn in
 * blue while driving; everything behind the car is simply not drawn ("eaten",
 * like Google Maps navigation).
 *
 * @param renderIndex the render line (may be simplified vs the matching route)
 * @param carOnRoute  the car's cut point on the matching route
 * @param travelledMeters along-route progress on the matching route
 *
 * The cut point is projected onto the render line only near the expected
 * progress (± window), so a street the route uses twice is never confused.
 * Returns the render line itself (same identity) when nothing is travelled.
 */
export function trimRouteAhead(
  renderIndex: RouteIndex,
  carOnRoute: LatLng | null,
  travelledMeters: number,
  config: TrimWindowConfig,
): LatLng[] {
  const { coords, cumulative } = renderIndex;
  if (coords.length < 2 || !carOnRoute || !isValidCoordinate(carOnRoute) || !(travelledMeters > 0)) {
    return coords;
  }
  const windowMeters = config.searchWindowMeters + config.lengthToleranceRatio * travelledMeters;
  // Nearest point near the expected progress; ties between two passes over
  // identical geometry (U-turn at a roundabout) go to the pass whose
  // along-route distance is closest to the car's progress.
  const proj = projectOnPathWindow(
    carOnRoute, coords, cumulative,
    travelledMeters - windowMeters, travelledMeters + windowMeters,
    travelledMeters, config.continuityWeight,
  );
  const bestI = proj ? proj.segmentIndex : -1;
  const bestT = proj ? proj.t : 0;
  const bestSnap = proj ? proj.snapped : carOnRoute;
  if (bestI < 0) {
    // Progress beyond the render line's (slightly shorter) length → at the end.
    const last = coords[coords.length - 1];
    return travelledMeters >= cumulative[cumulative.length - 1] ? [last, last] : coords;
  }
  // Drop vertices at/behind the cut so the line never doubles back under the car.
  const nextVertex = bestT >= 1 ? bestI + 2 : bestI + 1;
  const ahead = coords.slice(nextVertex);
  ahead.unshift(bestSnap);
  return ahead.length >= 2 ? ahead : [bestSnap, bestSnap];
}

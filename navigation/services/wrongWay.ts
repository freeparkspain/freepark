import { LatLng } from '../../types/parking';
import { WrongWayConfig } from '../../types/navigation';
import { MIN_SEGMENT_FOR_BEARING_METERS } from '../../constants/navigation';
import { haversineDistance } from '../../utils/geo';
import { projectOnSegment } from '../geometry';
import { segmentBearing, shortestBearingDelta } from './bearing';

// ─── Wrong-way (U-turn) detection (pure, framework-free) ──────────────────────
// A car that turned around is still ON the route line (it drives back along
// it), so distance-based off-route logic never fires and snapping keeps the
// arrow on the route facing forward. The only reliable signal is the GPS
// course: when it points against the route the driver is going the wrong way.
// All decisions here are pure and unit-tested; thresholds: WRONG_WAY_CONFIG.

export interface HeadingInput {
  bearingDegrees: number | null;
  speedMps:       number | null;
}

/** GPS course when it is trustworthy (moving fast enough), else null. */
export function reliableHeading(sample: HeadingInput, minSpeedMps: number): number | null {
  if (sample.bearingDegrees == null || !Number.isFinite(sample.bearingDegrees)) return null;
  if (sample.speedMps == null || !(sample.speedMps >= minSpeedMps)) return null;
  return sample.bearingDegrees;
}

/** True when `heading` points against `routeBearing` by more than `oppositeDegrees`. */
export function headingOpposes(heading: number, routeBearing: number, oppositeDegrees: number): boolean {
  return Math.abs(shortestBearingDelta(routeBearing, heading)) > oppositeDegrees;
}

/**
 * Tri-state verdict from the angle between heading and route direction:
 * true = against the route, false = with it, null = ambiguous (turning).
 */
export function headingVerdict(
  deltaDegrees: number,
  config: Pick<WrongWayConfig, 'oppositeHeadingDegrees' | 'alignedHeadingDegrees'>,
): boolean | null {
  const delta = Math.abs(deltaDegrees);
  if (delta > config.oppositeHeadingDegrees) return true;
  if (delta < config.alignedHeadingDegrees) return false;
  return null;
}

/** Restricts a search to the route between two along-route distances. */
export interface AlongWindow {
  /** Cumulative along-route distance to each vertex (metres). */
  cumulative: number[];
  fromMeters: number;
  toMeters:   number;
}

/**
 * Smallest angle between `heading` and the direction of any route segment
 * within `radiusMeters` of `location` (and, when given, inside `window` along
 * the route) — null when no segment qualifies. Taking the BEST-aligned nearby
 * segment keeps a route that passes the same street twice (out and back) from
 * being mistaken for wrong-way driving; the window keeps an earlier/later pass
 * or a parallel one-way street from masking a real U-turn.
 */
export function nearbyRouteHeadingDelta(
  points: LatLng[],
  location: LatLng,
  heading: number,
  radiusMeters: number,
  window?: AlongWindow,
): number | null {
  let best: number | null = null;
  for (let i = 0; i < points.length - 1; i++) {
    if (window && (window.cumulative[i + 1] < window.fromMeters || window.cumulative[i] > window.toMeters)) continue;
    const a = points[i];
    const b = points[i + 1];
    const proj = projectOnSegment(location, a, b);
    if (proj.distanceMeters > radiusMeters) continue;
    // Degenerate (duplicate) vertices carry no direction.
    if (haversineDistance(a, b) < MIN_SEGMENT_FOR_BEARING_METERS) continue;
    const delta = Math.abs(shortestBearingDelta(segmentBearing(a, b), heading));
    if (best === null || delta < best) best = delta;
  }
  return best;
}

export type NearbyRouteConfig = Pick<
  WrongWayConfig,
  'nearbyRouteRadiusMeters' | 'oppositeHeadingDegrees' | 'alignedHeadingDegrees' |
  'progressWindowBehindMeters' | 'progressWindowAheadMeters'
>;

/**
 * Per-sample verdict for the navigation engine: does a reliable heading oppose
 * every nearby part of the route around the car's progress (`anchorMeters`)?
 * null = no opinion (no heading, no route near, or an ambiguous angle such as
 * mid-turn). Without `cumulative` the whole route is considered.
 */
export function headingOpposesNearbyRoute(
  points: LatLng[],
  location: LatLng,
  heading: number | null,
  config: NearbyRouteConfig,
  progress?: { cumulative: number[]; anchorMeters: number },
): boolean | null {
  if (heading == null) return null;
  const window = progress
    ? {
        cumulative: progress.cumulative,
        fromMeters: progress.anchorMeters - config.progressWindowBehindMeters,
        toMeters:   progress.anchorMeters + config.progressWindowAheadMeters,
      }
    : undefined;
  const delta = nearbyRouteHeadingDelta(points, location, heading, config.nearbyRouteRadiusMeters, window);
  if (delta === null) return null;
  return headingVerdict(delta, config);
}

/**
 * Debounces per-sample verdicts into a stable wrong-way state with hysteresis:
 * N consecutive opposing samples to enter, M consecutive agreeing samples to
 * leave. `null` samples (slow / no heading) neither confirm nor clear.
 */
export class WrongWayDetector {
  private wrongWay = false;
  private opposingStreak = 0;
  private agreeingStreak = 0;

  constructor(private readonly config: Pick<WrongWayConfig, 'enterSamples' | 'exitSamples'>) {}

  get isWrongWay(): boolean {
    return this.wrongWay;
  }

  /** Feed one sample's verdict; returns the (possibly updated) state. */
  update(opposes: boolean | null): boolean {
    if (opposes === null) return this.wrongWay;
    if (opposes) {
      this.opposingStreak++;
      this.agreeingStreak = 0;
      if (!this.wrongWay && this.opposingStreak >= this.config.enterSamples) this.wrongWay = true;
    } else {
      this.agreeingStreak++;
      this.opposingStreak = 0;
      if (this.wrongWay && this.agreeingStreak >= this.config.exitSamples) this.wrongWay = false;
    }
    return this.wrongWay;
  }

  reset(): void {
    this.wrongWay = false;
    this.opposingStreak = 0;
    this.agreeingStreak = 0;
  }
}

import { LatLng } from '../../types/parking';
import {
  CarTrackingConfig,
  LocationSample,
  MatchedLocation,
  NavigationLocation,
  RouteHeadingVerdict,
  WrongWayConfig,
} from '../../types/navigation';
import { resolveTravelBearing } from './bearing';
import { matchToRoute, PrevMatch, RouteIndex } from './routeMatcher';
import { headingOpposes, reliableHeading } from './wrongWay';

// ─── Car display decision per GPS sample (pure, framework-free) ──────────────
// Where to draw the arrow and which way it faces. Normally: snapped onto the
// route, facing along it. When the car drives AGAINST the route (U-turn, wrong
// direction at the start) the arrow follows the real position and heading
// instead — otherwise it is drawn on the route facing forward while sliding
// backwards, then sticks when the matcher holds progress.
//
// The wrong-way decision itself is NOT made here: it comes from useNavigation
// (the same verdict that triggers the reroute), so the arrow and the reroute
// always agree. Snapping resumes once that verdict clears, from the car's real
// progress — no jump, no spin.

export interface CarDisplayInput {
  routeIndex:        RouteIndex;
  sample:            LocationSample;
  /** The navigation hook's verdict for this sample (null = none: normal driving). */
  verdict:           RouteHeadingVerdict | null;
  prevMatch:         PrevMatch | null;
  /** Position the arrow was drawn at on the previous sample. */
  prevMatched:       LatLng | null;
  lastStableBearing: number;
  tracking:          CarTrackingConfig;
  wrongWayConfig:    WrongWayConfig;
}

export interface CarDisplayResult {
  /** Route match; `matchedPosition` is the real position when not snapped. */
  match:     MatchedLocation;
  /** Where the arrow should move to. */
  target:    LatLng;
  /** Which way the arrow should face (degrees). */
  bearing:   number;
  /** The arrow follows the real car (wrong-way), not the route. */
  followReal: boolean;
  /**
   * CONFIRMED wrong-way (debounced). Only this may move the route cut
   * backwards — a single opposing sample only detaches the arrow.
   */
  wrongWay:   boolean;
}

export function resolveCarDisplay(input: CarDisplayInput): CarDisplayResult {
  const {
    routeIndex, sample, verdict, prevMatch, prevMatched, lastStableBearing,
    tracking, wrongWayConfig,
  } = input;
  const wrongWay = verdict?.wrongWay ?? false;

  const heading = reliableHeading(sample, wrongWayConfig.minSpeedMps);

  const raw = matchToRoute(routeIndex, sample.position, prevMatch, tracking, {
    headingDegrees: heading,
    wrongWay:       wrongWayConfig,
    // While wrong-way, track the real (backward) progress so the matcher
    // resumes at the right place after the car turns back.
    allowBackward:  wrongWay,
  });

  // Follow the real car on the FIRST opposing sample already (never slide
  // backwards facing forward), and for as long as wrong-way is confirmed. The
  // verdict only ever says "opposes" for a RELIABLE heading (≥ minSpeedMps).
  // No verdict yet = a new route was just applied: when it starts against the
  // driving direction (no other way to turn), the arrow and the map would face
  // backwards until the next fix, so the heading is compared here.
  const followReal = wrongWay || (verdict
    ? verdict.opposesRoute === true
    : heading !== null && headingOpposes(heading, raw.bearing, wrongWayConfig.oppositeHeadingDegrees));

  const match: MatchedLocation = followReal
    ? { ...raw, matchedPosition: sample.position, isSnappedToRoute: false }
    : raw;

  // No opposite-heading override here: below the reliable-heading speed the GPS
  // course is noise (a car creeping at 5–9 km/h must not flip 180°), and above
  // it `followReal` already uses the real heading.
  const bearing = resolveTravelBearing({
    snapped:             match.isSnappedToRoute,
    segmentBearing:      raw.bearing,
    gpsBearing:          sample.bearingDegrees,
    speedMps:            sample.speedMps,
    prevMatched,
    currentMatched:      match.matchedPosition,
    lastStable:          lastStableBearing,
    minReliableSpeedMps: tracking.minReliableSpeedMps,
  });

  return { match, target: match.matchedPosition, bearing, followReal, wrongWay };
}

/**
 * The same fix without its wrong-way verdict — published when a new route is
 * applied, because the verdict was computed against the OLD route.
 */
export function withoutRouteVerdict(location: NavigationLocation | null): NavigationLocation | null {
  if (!location || location.routeHeading === undefined) return location;
  const { routeHeading: _stale, ...rest } = location;
  return rest;
}

/**
 * Progress at which the arrow's next glide starts. Normally the previous
 * match; right after a route change there is none, so the arrow's displayed
 * position is located on the NEW route instead — the line then doesn't start
 * ahead of an arrow still gliding from where it was.
 */
export function glideStartProgress(
  routeIndex: RouteIndex,
  prevMatch: PrevMatch | null,
  displayedPosition: LatLng | null,
  tracking: CarTrackingConfig,
): number | null {
  if (prevMatch) return prevMatch.progressMeters;
  if (!displayedPosition) return null;
  return matchToRoute(routeIndex, displayedPosition, null, tracking).routeProgressMeters;
}

/**
 * Where to cut the drawn route for this sample (along-route metres).
 * - At the progress where the arrow's glide STARTS (the previous sample's
 *   progress): the arrow then glides onto the line's start instead of the line
 *   starting ahead of the still-gliding arrow. After a teleport (or on the
 *   first sample) the arrow is already at the target, so cut there.
 * - Never backwards (GPS jitter would make the line start "breathe"), except
 *   while driving the wrong way, where the line regrows with the real progress.
 * The caller resets `previousCut` to null on a new route.
 */
export function nextRouteCutProgress(params: {
  previousCut:   number | null;
  glideStart:    number | null;
  target:        number;
  teleported:    boolean;
  allowBackward: boolean;
}): number {
  const { previousCut, glideStart, target, teleported, allowBackward } = params;
  if (allowBackward) return target;
  const candidate = teleported || glideStart === null ? target : glideStart;
  return previousCut === null ? candidate : Math.max(previousCut, candidate);
}

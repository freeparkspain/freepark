import { LatLng } from '../types/parking';
import {
  NavigationConfig,
  NavigationProgress,
  NavigationRoute,
  NavigationStep,
  WrongWayConfig,
} from '../types/navigation';
import { haversineDistance } from '../utils/geo';
import { PROGRESS_CONTINUITY_WEIGHT, WRONG_WAY_CONFIG } from '../constants/navigation';
import { cumulativeDistances, projectOnPath, projectOnPathWindow } from './geometry';
import { headingOpposesNearbyRoute } from './services/wrongWay';

// ─── NavigationEngine (pure, framework-free) ──────────────────────────────────
// Given a route + config, turns a raw GPS position into everything the UI and
// voice need: progress along the polyline, the upcoming maneuver, distances,
// remaining time, off-route status and arrival. No React/Activity/Context — it
// is a plain object so it can be exercised entirely from unit tests.
//
// Maneuver switching is driven by ALONG-PATH progress, not by raw distance to a
// maneuver coordinate — the latter misfires on parallel roads where a maneuver
// point can be metres away yet belong to a different segment.

export class NavigationEngine {
  private readonly cumPoints: number[];
  /** Along-route distance at which each step's maneuver occurs. */
  private readonly stepStart: number[];
  private readonly destination: LatLng;

  constructor(
    private readonly route: NavigationRoute,
    private readonly config: NavigationConfig,
    private readonly wrongWayConfig: WrongWayConfig = WRONG_WAY_CONFIG,
  ) {
    this.cumPoints = cumulativeDistances(route.points);
    this.destination = route.points[route.points.length - 1];

    this.stepStart = new Array(route.steps.length);
    let acc = 0;
    for (let i = 0; i < route.steps.length; i++) {
      this.stepStart[i] = acc;
      acc += route.steps[i].distanceMeters;
    }
  }

  get totalDistanceMeters(): number {
    return this.route.totalDistanceMeters;
  }

  /**
   * Compute progress for `location`. `minTravelledMeters` (optional) enforces
   * forward-only progress: pass the previous tick's travelled distance so a
   * momentary GPS snap onto an earlier parallel segment can't rewind the
   * maneuver sequence.
   *
   * `reliableHeadingDegrees` (optional) is the GPS course when it can be trusted
   * (see wrongWay.reliableHeading). It feeds `headingOpposesRoute`: a car that
   * turned around is still ON the route line, so distance alone never marks it
   * off-route — its heading does.
   *
   * `anchorMeters` (optional, default `minTravelledMeters`) is where the car was
   * last matched along the route (the previous `matchedAlongMeters`). The car
   * is projected — and its heading compared — only within a window around it,
   * so another pass over the same street, or a parallel one-way street, is not
   * mistaken for the car's position. Falls back to the whole route when nothing
   * in the window is within the off-route distance, and — via
   * `sinceLastFixMs` — after a GPS gap longer than `gpsGapFallbackAfterMs`
   * (tunnel): the car may then be far ahead, and a parallel opposite leg inside
   * the old window must not be taken for its position (spurious wrong-way).
   */
  computeProgress(
    location: LatLng,
    minTravelledMeters = 0,
    reliableHeadingDegrees: number | null = null,
    anchorMeters: number = minTravelledMeters,
    sinceLastFixMs: number | null = null,
  ): NavigationProgress {
    const w = this.wrongWayConfig;
    const afterGap = sinceLastFixMs !== null && sinceLastFixMs > w.gpsGapFallbackAfterMs;
    const windowed = afterGap ? null : projectOnPathWindow(
      location, this.route.points, this.cumPoints,
      anchorMeters - w.progressWindowBehindMeters,
      anchorMeters + w.progressWindowAheadMeters,
      anchorMeters,
      PROGRESS_CONTINUITY_WEIGHT,
    );
    const proj = windowed && windowed.distanceMeters <= this.config.offRouteThresholdMeters
      ? windowed
      : projectOnPath(location, this.route.points, this.cumPoints);
    const travelled = Math.max(proj.alongMeters, minTravelledMeters);

    const total = this.route.totalDistanceMeters;
    const remainingDistance = Math.max(0, total - travelled);
    const remainingDuration =
      total > 0 ? this.route.totalDurationSeconds * (remainingDistance / total) : 0;

    const { currentStepIndex, upcomingStep, distanceToNextManeuver } =
      this.resolveManeuver(travelled);

    const straightToDestination = haversineDistance(location, this.destination);
    // Projection clamps a point beyond the route to its final vertex, making
    // remainingDistance zero even when the real GPS fix is hundreds of metres
    // past or beside the destination. Arrival must therefore be confirmed by
    // actual spatial proximity, not along-route projection alone.
    const hasArrived = straightToDestination <= this.config.destinationArrivalRadiusMeters;

    const isOffRoute = proj.distanceMeters > this.config.offRouteThresholdMeters;
    const headingOpposesRoute = headingOpposesNearbyRoute(
      this.route.points, location, reliableHeadingDegrees, w,
      { cumulative: this.cumPoints, anchorMeters: proj.alongMeters },
    );

    return {
      currentStepIndex,
      upcomingStep,
      distanceToNextManeuverMeters: distanceToNextManeuver,
      remainingDistanceMeters:  remainingDistance,
      remainingDurationSeconds: remainingDuration,
      distanceToRouteMeters:    proj.distanceMeters,
      snappedPosition:          proj.snapped,
      travelledMeters:          travelled,
      isOffRoute,
      hasArrived,
      headingOpposesRoute,
      matchedAlongMeters:       proj.alongMeters,
    };
  }

  /**
   * Resolve which step the driver is on and what maneuver is next, from the
   * along-route distance travelled. The "current instruction" the UI shows is
   * the UPCOMING step's maneuver (e.g. while on step i you're approaching the
   * turn that begins step i+1).
   */
  private resolveManeuver(travelled: number): {
    currentStepIndex: number;
    upcomingStep: NavigationStep | null;
    distanceToNextManeuver: number;
  } {
    const steps = this.route.steps;
    let i = 0;
    while (i + 1 < steps.length && this.stepStart[i + 1] <= travelled) i++;

    const upcomingIndex = i + 1;
    if (upcomingIndex >= steps.length) {
      // Past the last maneuver — effectively arriving.
      return {
        currentStepIndex: i,
        upcomingStep: steps[steps.length - 1] ?? null,
        distanceToNextManeuver: 0,
      };
    }

    return {
      currentStepIndex: i,
      upcomingStep: steps[upcomingIndex],
      distanceToNextManeuver: Math.max(0, this.stepStart[upcomingIndex] - travelled),
    };
  }
}

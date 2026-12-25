import {
  CarAnimationConfig,
  CarTrackingConfig,
  NavigationCameraConfig,
  NavigationConfig,
  RoutingConfig,
  RoutingProvider,
  ValhallaConfig,
  WrongWayConfig,
} from '../types/navigation';

// ─── Routing engine selection ─────────────────────────────────────────────────
// EXPO_PUBLIC_ROUTING_PROVIDER = valhalla | osrm.
//   • valhalla (default whenever EXPO_PUBLIC_VALHALLA_URL is set): self-hosted,
//     see infra/valhalla and docs/ROUTING.md.
//   • osrm: EXPO_PUBLIC_OSRM_BASE_URL, defaulting to the PUBLIC demo server —
//     development only, and labelled as such in the UI.
// If neither Valhalla nor an explicit provider is configured, the app falls
// back to the public OSRM demo so development keeps working, and says so.

const trimUrl = (value: string | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed.replace(/\/+$/, '') : null;
};

const DEFAULT_OSRM_BASE_URL = 'https://router.project-osrm.org';
const VALHALLA_URL = trimUrl(process.env.EXPO_PUBLIC_VALHALLA_URL);
const OSRM_URL = trimUrl(process.env.EXPO_PUBLIC_OSRM_BASE_URL);
const REQUESTED_PROVIDER = process.env.EXPO_PUBLIC_ROUTING_PROVIDER?.trim().toLowerCase();

export const ROUTING_PROVIDER: RoutingProvider =
  REQUESTED_PROVIDER === 'osrm' ? 'osrm'
    : REQUESTED_PROVIDER === 'valhalla' ? 'valhalla'
      : VALHALLA_URL ? 'valhalla' : 'osrm';

/** True when routing uses the public OSRM demo (not for production). */
export const ROUTING_IS_PUBLIC_DEMO = ROUTING_PROVIDER === 'osrm' && OSRM_URL === null;

export const ROUTING_CONFIG: RoutingConfig = {
  baseUrl:          OSRM_URL ?? DEFAULT_OSRM_BASE_URL,
  requestTimeoutMs: 15_000,
};

/** null when the Valhalla provider is selected but no URL is configured. */
export const VALHALLA_CONFIG: ValhallaConfig | null = VALHALLA_URL
  ? { baseUrl: VALHALLA_URL, requestTimeoutMs: 15_000, language: 'en-US' }
  : null;

export const ROUTING_PROVIDER_LABEL =
  ROUTING_PROVIDER === 'valhalla'
    ? 'Valhalla (self-hosted)'
    : ROUTING_IS_PUBLIC_DEMO ? 'Public OSRM demo — development only' : 'OSRM (self-hosted)';

// ─── Navigation tuning ────────────────────────────────────────────────────────

export const NAVIGATION_CONFIG: NavigationConfig = {
  // Tightened from 50 m / 3 confirmations / 10 s cooldown — a driver who
  // misses a turn was staying "guided" on the old route for several seconds
  // after clearly diverging. Still requires 2 consecutive samples (not a
  // single GPS blip) before recalculating, just fewer of them.
  offRouteThresholdMeters:        40,
  offRouteConfirmationsRequired:  2,
  rerouteCooldownMillis:          6_000,
  destinationArrivalRadiusMeters: 25,
  maxUsableAccuracyMeters:        40,
};

// ─── Wrong-way / U-turn handling ──────────────────────────────────────────────
// A car driving against the route (missed turn + U-turn, or a route that starts
// in the other direction) used to stay snapped onto the route: the arrow faced
// forward while sliding backwards, and because the car was still ON the route
// line the engine never saw it as off-route, so no reroute happened. With a
// reliable GPS course that opposes the route the arrow now follows the real
// position/heading and the trip is rerouted at once (like Google Maps).
export const WRONG_WAY_CONFIG: WrongWayConfig = {
  // 120° leaves normal turns (≤ ~90° off the segment being left) alone.
  oppositeHeadingDegrees:       120,
  // Back "with" the route only when clearly aligned (hysteresis vs 120°).
  alignedHeadingDegrees:        60,
  // ~9 km/h — iOS/Android course over ground is noisy below walking-plus speed.
  minSpeedMps:                  2.5,
  // At ~1 Hz GPS: wrong-way after ~2 s, cleared after ~2 s back in direction.
  enterSamples:                 2,
  exitSamples:                  2,
  // Same corridor as the off-route threshold: closer parts of the route count.
  nearbyRouteRadiusMeters:      40,
  // Only route parts near the car's PROGRESS count (a one-way twin street or
  // an earlier pass over the same street must not mask a U-turn).
  progressWindowBehindMeters:   50,
  progressWindowAheadMeters:    150,
  // After a GPS gap this long the car may be anywhere ahead: match it on the
  // whole route, not in the window around its last known progress (where a
  // parallel opposite leg could be the only nearby candidate).
  gpsGapFallbackAfterMs:        5_000,
  // Larger than typical GPS error, smaller than the snap distance.
  opposingSegmentPenaltyMeters: 25,
};

/**
 * Reroute requests carry the car's heading so the new route starts in the
 * direction the car is already driving (no immediate "make a U-turn" route that
 * would be detected as wrong-way again).
 */
export const ROUTING_HEADING_CONFIG = {
  /** Valhalla `heading_tolerance` for the origin (degrees; Valhalla default 60). */
  valhallaHeadingToleranceDegrees: 60,
  /** OSRM `bearings` range for the origin (degrees either side). */
  osrmBearingRangeDegrees:         60,
} as const;

/** Route segments shorter than this have no meaningful direction. */
export const MIN_SEGMENT_FOR_BEARING_METERS = 0.5;

/**
 * Where a route uses the same street twice (out-and-back via a roundabout,
 * legs with identical geometry) the nearest point is ambiguous. Each metre of
 * along-route distance between a candidate and the expected progress costs
 * this many metres, so the pass the car is really on wins.
 */
export const PROGRESS_CONTINUITY_WEIGHT = 0.1;
/**
 * Going BACKWARDS along the route is this many times as expensive as going
 * forwards: at a U-turn roundabout (out and back over identical geometry) the
 * car is about to continue on the later pass, not to reverse on the earlier.
 */
export const PROGRESS_BACKWARD_COST_FACTOR = 2;

/**
 * App-level distance filter for a STOPPED car. The watcher has no distance
 * filter (see below), so a car at a red light gets 1 Hz fixes that jitter by a
 * few metres. Every fix still feeds the GPS health monitor, but the car, the
 * route cut and the camera only move when the car is moving or really moved.
 */
export const STATIONARY_FILTER_CONFIG = {
  /** At or below this speed (m/s) a fix may be jitter of a stopped car. */
  maxStationarySpeedMps: 0.5,
  /** Ignore moves smaller than accuracy × this… */
  accuracyFactor:        0.5,
  /** …but at least this many metres… */
  minMoveMeters:         3,
  /** …and never more than this. */
  maxMoveMeters:         12,
} as const;

// ─── Live location watcher ────────────────────────────────────────────────────
// distanceInterval MUST be 0: with a distance filter (it was 5 m) iOS delivers
// no fix at all while the car stands still (traffic light, jam), so the GPS
// watchdog declared "GPS signal lost" although the signal was fine.
export const LOCATION_WATCH_CONFIG = {
  /** Android update cadence (iOS delivers ~1 Hz with BestForNavigation). */
  timeIntervalMs:         1_000,
  /** 0 = no distance filter: fixes keep coming while stationary. */
  distanceIntervalMeters: 0,
  /** A one-shot liveness probe gives up after this long. */
  probeTimeoutMs:         4_000,
  /** A probe fix older than this does not prove the GPS is alive. */
  probeMaxAgeMs:          8_000,
  /**
   * A native one-shot request still pending after this long is considered hung
   * and no longer blocks a fresh probe (otherwise one hung request would
   * disable liveness probing for the rest of the trip).
   */
  probeStaleAfterMs:      12_000, // 3 × probeTimeoutMs
} as const;

// ─── Route line trimming ("eaten" route behind the car) ──────────────────────
export const ROUTE_TRIM_CONFIG = {
  /**
   * The drawn route is cut at the car's along-route progress rounded DOWN to
   * steps of this size: it is re-trimmed only when the car crosses a step — no
   * native polyline update while standing still (on Apple Maps every
   * coordinate update re-adds the overlay), and the line never starts ahead
   * of the arrow (≤ one step stays under it).
   */
  minUpdateMeters:        5,
  /**
   * The car is located on the SIMPLIFIED render line by projecting it onto the
   * part of that line within this distance of its along-route progress (never
   * onto an earlier/later pass over the same street).
   */
  searchWindowMeters:     150,
  /** Extra window per metre travelled (simplification shortens the line slightly). */
  lengthToleranceRatio:   0.05,
  /** Tie-break between passes over identical geometry (see PROGRESS_CONTINUITY_WEIGHT). */
  continuityWeight:       PROGRESS_CONTINUITY_WEIGHT,
} as const;

// ─── Voice guidance distances (metres before the maneuver) ────────────────────
// Staged pre-announcements; the manager de-dupes per (step, stage) and skips
// stages that don't fit between two close maneuvers. Adapted to speed at call
// time (faster driving → announce earlier).
export const VOICE_STAGE_DISTANCES_M = [500, 200, 50] as const;

/** Below this distance to the maneuver, announce the maneuver itself ("now"). */
export const VOICE_IMMEDIATE_DISTANCE_M = 30;

/** How far ahead (seconds of travel) the earliest prompt should aim for. */
export const VOICE_LOOKAHEAD_SECONDS = 20;

// ─── Car marker / camera tuning ───────────────────────────────────────────────

export const CAR_ANIMATION_CONFIG: CarAnimationConfig = {
  minimumDurationMs:            250,
  maximumDurationMs:            1_200,
  immediateJumpThresholdMeters: 150,
};

export const CAR_TRACKING_CONFIG: CarTrackingConfig = {
  maximumSnapDistanceMeters:     35,
  maximumBackwardProgressMeters: 20,
  searchSegmentsBehind:          15,
  searchSegmentsAhead:           100,
  minReliableSpeedMps:           1.5, // ~5.4 km/h — below this, ignore GPS heading
};

export const NAVIGATION_CAMERA_CONFIG: NavigationCameraConfig = {
  // Comfortable base driving zoom for city speed; drivingZoom() zooms out
  // further as speed rises so more road ahead is visible.
  // Close, street-level view like Google Maps navigation at city speed.
  zoom:                        17.6,
  // Heading-up perspective leaves more road visible ahead, matching familiar
  // driving navigation while keeping labels and the route easy to read.
  pitch:                       45,
  carVerticalPositionRatio:    0.7,
  animationDurationMs:         500,
  minimumPositionUpdateMeters: 2,
  minimumBearingUpdateDegrees: 3,
};

/**
 * Apple Maps markers cannot rotate (`rotation` / `flat` are Google-only), so the
 * car arrow is turned by (car bearing − map heading) in JS. While the driver
 * moves the map by hand its heading is read back at most this often.
 */
export const MAP_HEADING_POLL_MS = 120;

// Zoom used to show a tapped parking during a trip (street level, like
// tapping a place in Google Maps while navigating).
export const NAV_FOCUS_PARKING_ZOOM = 17.5;

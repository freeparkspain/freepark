import { LatLng } from './parking';

// ─── Domain models ────────────────────────────────────────────────────────────
// These are the app's OWN navigation models — deliberately decoupled from the
// OSRM JSON shape (see services/navigation/osrmTypes.ts). Nothing outside the
// OSRM mapper should ever touch the raw API structures.

/** OSRM maneuver `type` values we handle explicitly (others fall back). */
export type ManeuverType =
  | 'depart'
  | 'arrive'
  | 'turn'
  | 'continue'
  | 'merge'
  | 'on ramp'
  | 'off ramp'
  | 'fork'
  | 'end of road'
  | 'roundabout'
  | 'rotary'
  | 'roundabout turn'
  | 'new name'
  | 'notification'
  | 'use lane';

/** OSRM maneuver `modifier` values. */
export type ManeuverModifier =
  | 'left'
  | 'right'
  | 'slight left'
  | 'slight right'
  | 'sharp left'
  | 'sharp right'
  | 'straight'
  | 'uturn';

export interface NavigationStep {
  /** Human-readable, localized (RU) instruction for this maneuver. */
  instruction:     string;
  /** Where the maneuver physically happens (start of this step). */
  maneuverLocation: LatLng;
  /** Length of this step — distance travelled until the NEXT maneuver. */
  distanceMeters:  number;
  durationSeconds: number;
  maneuverType:    string;
  maneuverModifier: string | null;
  streetName:      string | null;
  /** Roundabout/rotary exit number, when OSRM provides one. */
  exit:            number | null;
}

export interface NavigationRoute {
  points:              LatLng[];
  steps:               NavigationStep[];
  totalDistanceMeters: number;
  totalDurationSeconds: number;
}

// ─── Live location sample ─────────────────────────────────────────────────────

export interface LocationSample {
  position:        LatLng;
  /** Horizontal accuracy in metres (null when unknown). */
  accuracyMeters:  number | null;
  /** Course over ground in degrees clockwise from true north (null if unknown). */
  bearingDegrees:  number | null;
  /** Ground speed in m/s (null if unknown). */
  speedMps:        number | null;
  /** Sample timestamp (ms since epoch). */
  timestampMs:     number;
}

// ─── Engine output ────────────────────────────────────────────────────────────

export interface NavigationProgress {
  /** Index of the step the driver is currently travelling along. */
  currentStepIndex:          number;
  /** The upcoming maneuver the UI/voice should announce. */
  upcomingStep:              NavigationStep | null;
  distanceToNextManeuverMeters: number;
  remainingDistanceMeters:   number;
  remainingDurationSeconds:  number;
  /** Perpendicular distance from the driver to the route polyline. */
  distanceToRouteMeters:     number;
  /** Snapped position on the route (nearest point on the polyline). */
  snappedPosition:           LatLng;
  /** Distance travelled along the route so far. */
  travelledMeters:           number;
  isOffRoute:                boolean;
  hasArrived:                boolean;
  /**
   * True when a RELIABLE GPS heading points against every nearby part of the
   * route (U-turn / driving back along the route); false when it agrees with
   * one; null when there is no reliable heading or no route nearby.
   */
  headingOpposesRoute:       boolean | null;
  /**
   * Along-route position of the car's projection (NOT forward-only like
   * travelledMeters) — pass it back as the next sample's anchor so the
   * search window follows the car, also backwards during a U-turn.
   */
  matchedAlongMeters:        number;
}

/** The navigation hook's single wrong-way decision for one GPS sample. */
export interface RouteHeadingVerdict {
  /** This sample's reliable heading opposes the route (null = no opinion). */
  opposesRoute: boolean | null;
  /** Debounced: the car is driving against the route. */
  wrongWay:     boolean;
}

/** A GPS sample as published by useNavigation, with its route-heading verdict. */
export interface NavigationLocation extends LocationSample {
  routeHeading?: RouteHeadingVerdict;
}

// ─── State machine ────────────────────────────────────────────────────────────

export type NavigationState =
  | { kind: 'idle' }
  | { kind: 'requestingLocation' }
  | { kind: 'buildingRoute' }
  | {
      kind: 'navigating';
      currentInstruction:           string;
      streetName:                   string | null;
      distanceToNextManeuverMeters: number;
      remainingDistanceMeters:      number;
      remainingDurationSeconds:     number;
      etaEpochMs:                   number;
      maneuverType:                 string;
      maneuverModifier:             string | null;
      isMuted:                      boolean;
      isFollowingUser:              boolean;
      isRerouting:                  boolean;
      /** Distance already driven along the current route. */
      travelledMeters:              number;
      /** Live GPS quality (lost = no fix for a while). */
      gpsStatus:                    'ok' | 'weak' | 'lost';
    }
  | { kind: 'arrived'; destination: LatLng }
  | { kind: 'error'; message: string; recoverable: boolean; reason?: NavigationErrorReason };

/** Why navigation could not run — lets the UI offer the right fix. */
export type NavigationErrorReason = 'permission' | 'location_off' | 'no_fix' | 'route';

// ─── Configuration ────────────────────────────────────────────────────────────

/** Swap the base URL to point at a self-hosted OSRM without touching call sites. */
export interface RoutingConfig {
  baseUrl: string;
  /** Network timeout for a single routing request (ms). */
  requestTimeoutMs: number;
}

/** Self-hosted Valhalla (the primary routing engine). */
export interface ValhallaConfig {
  baseUrl: string;
  requestTimeoutMs: number;
  /** BCP-47 language for Valhalla's maneuver instructions. */
  language: string;
}

/**
 * Which routing engine builds routes. `valhalla` is the production path;
 * `osrm` is an explicit, configured fallback (public demo = development only).
 * Google Directions is not used anywhere.
 */
export type RoutingProvider = 'valhalla' | 'osrm';

export interface NavigationConfig {
  offRouteThresholdMeters:       number;
  offRouteConfirmationsRequired: number;
  rerouteCooldownMillis:         number;
  destinationArrivalRadiusMeters: number;
  /** GPS samples worse than this accuracy are ignored for off-route decisions. */
  maxUsableAccuracyMeters:       number;
}

/** Per-request routing hints (all optional — providers ignore what they can't use). */
export interface RouteRequestOptions {
  /**
   * Direction the car is currently travelling (degrees, 0 = north). When set,
   * the route should start in this direction instead of asking for a U-turn.
   */
  originHeadingDegrees?: number | null;
}

/** Wrong-way (U-turn) detection — see navigation/services/wrongWay.ts. */
export interface WrongWayConfig {
  /** Heading vs route-direction difference above which the car drives "against" the route. */
  oppositeHeadingDegrees: number;
  /**
   * …and below this the car counts as following the route again. Between the
   * two (e.g. mid-U-turn or in a bend) a sample neither confirms nor clears.
   */
  alignedHeadingDegrees:  number;
  /** GPS course is trusted for wrong-way decisions only at or above this speed (m/s). */
  minSpeedMps:            number;
  /** Consecutive opposing samples before wrong-way is declared… */
  enterSamples:           number;
  /** …and consecutive agreeing samples before it is cleared again. */
  exitSamples:            number;
  /** Route parts within this distance of the car are compared with its heading… */
  nearbyRouteRadiusMeters: number;
  /**
   * …and only those within this along-route window around the car's current
   * progress (behind / ahead), so a parallel one-way street or an earlier pass
   * over the same street can't mask a U-turn.
   */
  progressWindowBehindMeters: number;
  progressWindowAheadMeters:  number;
  /** Gap since the previous GPS fix after which the window is not used. */
  gpsGapFallbackAfterMs:      number;
  /**
   * Route matching: a segment whose direction opposes a reliable heading is
   * treated as this many metres further away, so the matcher prefers the leg
   * the car is really driving on where the route overlaps itself.
   */
  opposingSegmentPenaltyMeters: number;
}

// ─── Vehicle tracking / camera (car marker feature) ───────────────────────────

/** Result of matching a raw GPS point onto the active route. */
export interface MatchedLocation {
  rawPosition:             LatLng;
  matchedPosition:         LatLng;
  distanceFromRouteMeters: number;
  routeSegmentIndex:       number;
  routeProgressMeters:     number;
  bearing:                 number;
  isSnappedToRoute:        boolean;
  /**
   * Where the drawn route line is cut (along-route metres): the progress at
   * which the arrow's current glide STARTED, never moving backwards except
   * when driving the wrong way or on a new route. Set by useCarTracking.
   */
  displayProgressMeters?:  number;
}

export type NavigationCameraMode = 'following' | 'free' | 'overview';

export interface CarAnimationConfig {
  minimumDurationMs:            number;
  maximumDurationMs:            number;
  immediateJumpThresholdMeters: number;
}

export interface CarTrackingConfig {
  maximumSnapDistanceMeters:     number;
  maximumBackwardProgressMeters: number;
  searchSegmentsBehind:          number;
  searchSegmentsAhead:           number;
  /** Below this speed (m/s) GPS heading is considered unreliable. */
  minReliableSpeedMps:           number;
}

export interface NavigationCameraConfig {
  zoom:                       number;
  pitch:                      number;
  /** 0..1 — how far down the usable map the car sits (0.7 ≈ 70%). */
  carVerticalPositionRatio:   number;
  animationDurationMs:        number;
  minimumPositionUpdateMeters: number;
  minimumBearingUpdateDegrees: number;
}

/** Measured layout used to place the car below centre without hardcoded pixels. */
export interface MapViewportLayout {
  width:              number;
  height:             number;
  topOverlayHeight:   number;
  bottomOverlayHeight: number;
  safeAreaTop:        number;
  safeAreaBottom:     number;
}

export interface MapEdgePadding {
  top:    number;
  right:  number;
  bottom: number;
  left:   number;
}

/** Structured error surfaced to the UI (message is user-facing, English). */
export class NavigationError extends Error {
  constructor(
    message: string,
    readonly recoverable: boolean = true,
    readonly reason?: NavigationErrorReason,
  ) {
    super(message);
    this.name = 'NavigationError';
  }
}

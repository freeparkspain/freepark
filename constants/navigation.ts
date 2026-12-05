import {
  CarAnimationConfig,
  CarTrackingConfig,
  NavigationCameraConfig,
  NavigationConfig,
  RoutingConfig,
  RoutingProvider,
  ValhallaConfig,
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

// Zoom used to show a tapped parking during a trip (street level, like
// tapping a place in Google Maps while navigating).
export const NAV_FOCUS_PARKING_ZOOM = 17.5;

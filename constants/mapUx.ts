// ─── Map usability tuning (browsing + trip) ───────────────────────────────────
import type { TextKey } from '../i18n';

/** Parkings load by themselves once the map settles at/above this zoom. */
export const AUTO_SEARCH_MIN_ZOOM = 14;
/** Further out (down to this zoom) the parkings stored in the app appear by
 *  themselves, grouped in clusters — without a request to a public server. */
export const AUTO_STORED_MIN_ZOOM = 12;
/** Quiet time after the map settles before an automatic search starts. */
export const AUTO_SEARCH_DEBOUNCE_MS = 900;
/** Zoom-to-me on start: ~zoom 15.5 (street level, zones visible). */
export const USER_FOCUS_DELTA = 0.008;

/** "Parking near you" list (driving): height kept clear above it for buttons. */
export const NEARBY_LIST_HEIGHT = 128;

/** Space kept free above the bottom safe area for the map provider's logo
 *  (Apple Maps / Google) — the legend pill and attribution sit above it. */
export const MAP_LOGO_CLEARANCE = 28;

/** During a trip, parkings AROUND THE DESTINATION appear once this close to it… */
export const NAV_PARKING_SHOW_REMAINING_M = 1_200;
/** …within this radius of the destination (bounded so the guidance view stays clean). */
export const NAV_PARKING_RADIUS_M = 700;
export const NAV_PARKING_MAX = 120;

/** "Parking near me" while driving: radius around the car, list length, and how
 *  many of the nearest parkings the camera frames together with the car. */
export const NEAR_ME_RADIUS_M = 600;
export const NEAR_ME_MAX_ITEMS = 8;
export const NEAR_ME_FRAME_COUNT = 5;
/** Parkings behind the car (bearing off by more than this) rank lower… */
export const BEHIND_ANGLE_DEG = 110;
/** …by this many metres: turning back costs time. */
export const BEHIND_PENALTY_M = 250;

/** Apple Maps camera calibration from the browsing map, at most this often. */
export const APPLE_CALIBRATION_INTERVAL_MS = 5_000;

/**
 * List ordering: distance plus a penalty (metres) by fee status, so a free
 * parking slightly further away is listed before an unknown or paid one.
 */
export const NEARBY_TONE_PENALTY_M = {
  free:        0,
  likely:      80,
  conditional: 120,
  unknown:     200,
  review:      400,
  paid:        500,
  customers:   300,
} as const;

/** Camera for a chosen address / pin (≈ street level) and for a parking. */
export const PLACE_FOCUS_DELTA = 0.003;
export const PLACE_FLY_MS = 800;
export const PARKING_FOCUS_DELTA = 0.004;
export const PARKING_FLY_MS = 600;

/** Searched areas kept as separate boxes; beyond this the closest ones are
 *  merged (never dropped), so earlier finds never vanish from the map. */
export const MAX_SEARCH_ZONES = 32;

/** In-view parkings the render budget could not draw → this hint. */
export const TRUNCATED_HINT: TextKey = 'Zoom in to see all parkings';

/** A Recent parking the current filter hides: its saved point is shown instead. */
export const RECENT_HIDDEN_BY_FILTER_HINT: TextKey = 'Hidden by your filter — showing its saved point.';

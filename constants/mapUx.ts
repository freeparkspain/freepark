// ─── Map usability tuning (browsing + trip) ───────────────────────────────────

/** Parkings load by themselves once the map settles at/above this zoom. */
export const AUTO_SEARCH_MIN_ZOOM = 14;
/** Quiet time after the map settles before an automatic search starts. */
export const AUTO_SEARCH_DEBOUNCE_MS = 900;
/** Zoom-to-me on start: ~zoom 15.5 (street level, zones visible). */
export const USER_FOCUS_DELTA = 0.008;

/** "Parking near you" list. */
export const NEARBY_LIST_RADIUS_M = 1_500;
export const NEARBY_LIST_MAX_ITEMS = 12;
/** Height reserved above the list for floating buttons. */
export const NEARBY_LIST_HEIGHT = 128;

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
} as const;

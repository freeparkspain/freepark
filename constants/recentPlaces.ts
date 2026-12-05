// ─── "Recent" places under the search field (stored on this phone only) ──────

/** Longest list kept; the oldest entry is dropped beyond it. */
export const RECENT_PLACES_MAX = 15;
/** Two choices closer than this are one place (the newer one replaces it). */
export const RECENT_DEDUPE_METERS = 30;
/** Longest title stored (Photon names can be long). */
export const RECENT_PLACE_TITLE_MAX = 120;
/** Longest parking id accepted from storage. */
export const RECENT_PARKING_ID_MAX = 200;
/** Decimals of the coordinates in ids and coordinate titles (≈ 1 m). */
export const RECENT_COORD_DECIMALS = 5;
/** A Recent parking not in the map cache: area loaded around its saved point. */
export const RECENT_PARKING_LOOKUP_M = 300;

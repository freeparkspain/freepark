// ─── One size system for every control on the map screen ─────────────────────
// Floating controls share one height and one column; buttons inside sheets and
// cards share another. Components read these instead of picking their own
// numbers, so the screen keeps its proportions.

/** Side margin of everything floating over the map. */
export const SCREEN_GUTTER = 16;
/** Widest a card, sheet or bar over the map gets (tablets, landscape). */
export const MAX_OVERLAY_WIDTH = 560;
/** Widest a column of text gets on a full screen (parking details). */
export const MAX_READING_WIDTH = 680;
/** Tallest a bottom sheet gets, as a share of the screen; then it scrolls. */
export const SHEET_MAX_HEIGHT_RATIO = 0.75;
/** Gap between neighbouring floating controls. */
export const CONTROL_GAP = 10;

/** Height of the top row: search bar, filter pill, "Search this area". */
export const CONTROL_HEIGHT = 44;
export const CONTROL_RADIUS = CONTROL_HEIGHT / 2;
export const CONTROL_FONT_SIZE = 14;
export const CONTROL_ICON_SIZE = 20;

/** Round icon buttons on the right edge (recenter, voice). */
export const ROUND_BUTTON_SIZE = 48;
export const ROUND_BUTTON_ICON_SIZE = 22;

/** Main action buttons in sheets and cards ("Start trip", "Drive to…"). */
export const ACTION_BUTTON_HEIGHT = 48;
export const ACTION_BUTTON_RADIUS = 14;
export const ACTION_BUTTON_FONT_SIZE = 15;
export const ACTION_BUTTON_ICON_SIZE = 18;

/** Compact buttons inside list cards / chips ("Go", other parkings). */
export const SMALL_BUTTON_HEIGHT = 36;
export const SMALL_BUTTON_RADIUS = 12;

// ─── Text that must fit its control (Dynamic Type, small phones) ─────────────
/** Smallest touch target (Apple HIG): visual + hitSlop must reach this. */
export const MIN_TAP_TARGET = 44;
/** Largest system font scale for labels inside buttons, pills and chips. */
export const MAX_FONT_SCALE_CONTROL = 1.2;
/** Largest system font scale for body text in cards and sheets. */
export const MAX_FONT_SCALE_BODY = 1.4;
/** A one-line button label may shrink down to this scale before it is cut. */
export const MIN_FIT_SCALE = 0.8;

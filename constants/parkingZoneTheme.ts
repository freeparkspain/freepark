// ─── Selected parking zone styling (pure — no react-native imports) ───────────
// Kept here (not inline in ParkingLayer) so it can be unit-tested without
// pulling in native map components. The selected zone is the zone's own
// fee-status colour (constants/feeTheme), with a stronger fill and a deeper,
// wider outline — so it reads as "this one" without changing meaning.

import { ParkingTone, TONE_STYLES } from './feeTheme';

export interface ZoneStyle {
  fill:   string;
  stroke: string;
  width:  number;
}

export const ZONE_STROKE_WIDTH = 2.5;
export const SELECTED_ZONE_STROKE_WIDTH = 3.5;

const NO_FILL = 'rgba(0,0,0,0)';

/** Kerb lines in the "Zones" display. */
export const STREET_LINE_WIDTH = 5;
/** "Lines" display: every parking is one coloured stripe of this width
 *  (kerb line, or the line along a car park) — no areas, no outlines. */
export const STRIPE_WIDTH = 4;
/** The selected stripe: deeper colour, wider, on a white casing. */
export const SELECTED_STRIPE_WIDTH = 7;
export const SELECTED_STRIPE_CASING_WIDTH = 11;

/** Every (not selected) parking: translucent area + solid outline in its
 *  colour ("Zones"), or a plain stripe ("Lines"). */
export function zoneStyle(tone: ParkingTone, shape: 'area' | 'line' = 'area'): ZoneStyle {
  const style = TONE_STYLES[tone];
  return shape === 'line'
    ? { fill: NO_FILL, stroke: style.accent, width: STRIPE_WIDTH }
    : { fill: style.fill, stroke: style.accent, width: ZONE_STROKE_WIDTH };
}

/** The selected zone: same colour, stronger fill, deeper and wider outline. */
export function selectedZoneStyle(tone: ParkingTone): ZoneStyle {
  const style = TONE_STYLES[tone];
  return { fill: style.selectedFill, stroke: style.deep, width: SELECTED_ZONE_STROKE_WIDTH };
}

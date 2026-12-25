// ─── How parkings are drawn and which kinds are shown (pure) ─────────────────
// User choices from the map-view sheet / filter menu, persisted in
// store/useParkingStore. Labels are message keys — show them through t().

import type { TextKey } from '../i18n';

/** "zones": filled areas and thick kerb lines.
 *  "lines": every parking as ONE simple coloured line — kerb lines along
 *           streets, a line along each car park (no areas, no outlines).
 *  "markers": one "P" badge per parking (clusters when zoomed out).
 *  In zones / lines, a parking without a shape is a small dot, never a "P". */
export type MapDisplay = 'zones' | 'lines' | 'markers';
export const MAP_DISPLAYS: readonly MapDisplay[] = ['zones', 'lines', 'markers'];
export const MAP_DISPLAY_LABELS: Readonly<Record<MapDisplay, TextKey>> = {
  zones:   'Zones',
  lines:   'Lines',
  markers: 'P markers',
};
export const MAP_DISPLAY_HINTS: Readonly<Record<MapDisplay, TextKey>> = {
  zones:   'Car parks as coloured areas, street parking as thick kerb lines',
  lines:   'Every parking is one simple coloured line — along the kerb, or along the car park',
  markers: 'One P sign per parking',
};

export function isMapDisplay(value: unknown): value is MapDisplay {
  return value === 'zones' || value === 'lines' || value === 'markers';
}

/** Coarse parking kind used by the "Type" filter. */
export type ParkingKindGroup = 'street' | 'lot' | 'garage';
export const PARKING_KIND_GROUPS: readonly ParkingKindGroup[] = ['street', 'lot', 'garage'];
export const PARKING_KIND_GROUP_LABELS: Readonly<Record<ParkingKindGroup, TextKey>> = {
  street: 'Street',
  lot:    'Car parks',
  garage: 'Garages',
};

export function isParkingKindGroup(value: unknown): value is ParkingKindGroup {
  return value === 'street' || value === 'lot' || value === 'garage';
}

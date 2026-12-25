// ─── How each kind of destination looks (sheet header, Recent list) ──────────
import type { AppIconName } from '../components/AppIcon';
import type { TextKey } from '../i18n';
import type { SelectedDestination } from '../types/parking';

export type DestinationKind = SelectedDestination['type'];

export const DESTINATION_KIND_ICON: Readonly<Record<DestinationKind, AppIconName>> = {
  parking: 'car-outline',
  search:  'search-outline',
  pin:     'location-outline',
};

/** Plain words for the Recent list subtitle (message keys). */
export const DESTINATION_KIND_LABEL: Readonly<Record<DestinationKind, TextKey>> = {
  parking: 'Parking',
  search:  'Address',
  pin:     'Dropped pin',
};

/** Icon circle shared by the sheet header and the Recent list. */
export const DESTINATION_ICON_BG = '#EFF6FF';
export const DESTINATION_ICON_COLOR = '#0A67D8';
export const DESTINATION_ICON_SIZE = 19;

import { OsmParking } from '../types/parking';
import { ParkingKindGroup } from '../constants/mapDisplay';
import { TextKey, t } from '../i18n';

// ─── OSM parking tag helpers ──────────────────────────────────────────────────
// Shared so the marker, the free/paid filter, the suggestion card and the
// bottom sheet all classify a spot the exact same way — a single source of
// truth for "is this paid?" and "what do we call it?".

export type ParkingFeeStatus = 'free' | 'paid' | 'unknown';

/** Absence of an OSM fee tag means unknown, never implicitly free. */
export function parkingFeeStatus(tags: Record<string, string>): ParkingFeeStatus {
  const fee = (tags.fee ?? tags['parking:fee'])?.toLowerCase();
  if (fee === 'yes' || fee === 'paid') return 'paid';
  if (fee === 'no' || fee === 'free') return 'free';
  return 'unknown';
}

/** Compatibility helper for paid styling. Unknown remains visually neutral/free-like. */
export function isPaidParking(tags: Record<string, string>): boolean {
  return parkingFeeStatus(tags) === 'paid';
}

export function isFreeParking(tags: Record<string, string>): boolean {
  return parkingFeeStatus(tags) === 'free';
}

function vehicleAccess(tags: Record<string, string>): string | undefined {
  return (tags.motor_vehicle ?? tags.vehicle ?? tags.access)?.toLowerCase();
}

/** Not on the map at all: an ordinary driver can never park there. Customer
 *  car parks are shown (labelled "Customers only"). */
export function isRestrictedParking(tags: Record<string, string>): boolean {
  const access = vehicleAccess(tags);
  return access === 'no' || access === 'private' || access === 'permit' || access === 'residents';
}

/** Display name for a parking spot, preferring English, falling back to a label. */
export function parkingName(p: OsmParking): string {
  return p.tags.name ?? p.tags['name:en'] ?? p.tags['name:ru'] ?? t('Parking');
}

/** Kind of parking from OSM tags (or the server's kind), as a message key. */
function parkingKindKey(tags: Record<string, string>): TextKey {
  const kind = tags.__kind;
  const parking = (tags.parking ?? '').toLowerCase();
  if (tags.__parking_geometry === 'street' || kind === 'street'
      || ['street_side', 'lane', 'on_kerb', 'half_on_kerb', 'street'].includes(parking)) return 'Street parking';
  if (parking === 'underground' || kind === 'underground') return 'Underground garage';
  if (parking === 'multi-storey' || kind === 'multi_storey') return 'Multi-storey car park';
  if (kind === 'garage' || parking === 'garage_boxes') return 'Garage';
  if (parking === 'surface' || kind === 'surface') return 'Car park';
  return 'Parking';
}

/** Plain-language kind of parking in the app's language. */
export function parkingKindLabel(tags: Record<string, string>): string {
  return t(parkingKindKey(tags));
}

/** Kind group for the "Type" filter (same reading of the tags as the label). */
export function parkingKindGroup(tags: Record<string, string>): ParkingKindGroup {
  const label = parkingKindKey(tags);
  if (label === 'Street parking') return 'street';
  if (label === 'Underground garage' || label === 'Multi-storey car park' || label === 'Garage') return 'garage';
  return 'lot';
}

/**
 * Name to show in lists: the mapped name (for street parking this is the
 * street) or, when unnamed, its kind — never a meaningless "Parking" twice.
 */
export function parkingDisplayName(p: OsmParking): string {
  return p.tags.name ?? p.tags['name:es'] ?? p.tags['name:en'] ?? parkingKindLabel(p.tags);
}

import { GeoPoint, distanceMeters, projectOntoPath } from '../geo';
import { ParsedOsmElement } from './elements';

// ─── Garages mapped only by their entrance (shared by the app and importer) ──
// Many underground garages exist in OpenStreetMap only as an
// `amenity=parking_entrance` node. Such a node is shown as a parking when:
//   1. a driver may enter (no private / customers / permit / residents tag), and
//   2. the map says something that marks it as a public garage — a charge, a
//      public access value or a name. In Málaga most entrances are private
//      residential garages, so a bare node is NOT enough evidence, and
//   3. the garage is not on the map already (then the node is just its door).
// Its fee still comes from the tags alone: no fee tag → fee unknown.

/** An entrance this close to a mapped car park belongs to it. */
export const ENTRANCE_SAME_GARAGE_METERS = 60;
/** Same, when only the centre of the car park is known (no outline). */
export const ENTRANCE_NO_OUTLINE_METERS = 150;
/** …and so does one with the same name this close (large garages). */
export const ENTRANCE_SAME_NAME_METERS = 300;

const ACCESS_KEYS = ['motor_vehicle', 'vehicle', 'access'] as const;
const PUBLIC_VALUES = ['yes', 'permissive', 'public', 'designated', 'destination'];
const CLOSED_VALUES = ['no', 'private', 'customers', 'permit', 'residents', 'delivery', 'emergency', 'military'];

export function isParkingEntrance(tags: Record<string, string>): boolean {
  return tags.amenity === 'parking_entrance';
}

export function isPublicGarageEntrance(tags: Record<string, string>): boolean {
  if (!isParkingEntrance(tags)) return false;
  const values = ACCESS_KEYS.map((key) => (tags[key] ?? '').trim().toLowerCase());
  if (values.some((value) => CLOSED_VALUES.includes(value))) return false;
  // "fee=no" alone also describes the door of a block of flats.
  const paid = !!tags.fee && tags.fee.trim().toLowerCase() !== 'no';
  return paid || !!tags.name || values.some((value) => PUBLIC_VALUES.includes(value));
}

function sameName(a: ParsedOsmElement, b: ParsedOsmElement): boolean {
  const name = (a.tags.name ?? '').trim().toLowerCase();
  return name.length > 0 && name === (b.tags.name ?? '').trim().toLowerCase();
}

function isInside(point: GeoPoint, polygon: readonly GeoPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    if ((a.latitude > point.latitude) !== (b.latitude > point.latitude)) {
      const crossing = a.longitude
        + ((point.latitude - a.latitude) / (b.latitude - a.latitude)) * (b.longitude - a.longitude);
      if (point.longitude < crossing) inside = !inside;
    }
  }
  return inside;
}

function distanceToParking(point: GeoPoint, parking: ParsedOsmElement): number {
  if (parking.polygon && isInside(point, parking.polygon)) return 0;
  const outline = parking.polygon ?? parking.polyline;
  const toCentre = distanceMeters(point, parking.position);
  const projection = outline ? projectOntoPath(point, outline) : null;
  return projection ? Math.min(toCentre, projection.offsetMeters) : toCentre;
}

/**
 * The entrances that stand for a garage nothing else on the map represents.
 * Several entrances of one garage give one parking (the first one). Pure.
 */
export function standaloneGarageEntrances(
  entrances: readonly ParsedOsmElement[],
  parkings: readonly ParsedOsmElement[],
): ParsedOsmElement[] {
  const candidates = entrances.filter((entrance) => isPublicGarageEntrance(entrance.tags));
  if (candidates.length === 0) return [];
  // Kerb parking next to a garage door is a different parking.
  const known = parkings.filter((parking) => parking.tags.__parking_geometry !== 'street'
    && parking.tags.parking !== 'street_side' && parking.tags.parking !== 'lane');
  const result: ParsedOsmElement[] = [];
  for (const entrance of candidates) {
    const represented = [...known, ...result].some((parking) => {
      const distance = distanceToParking(entrance.position, parking);
      const hasOutline = !!(parking.polygon ?? parking.polyline) || parking.osmId.startsWith('n');
      return distance <= (hasOutline ? ENTRANCE_SAME_GARAGE_METERS : ENTRANCE_NO_OUTLINE_METERS)
        || (distance <= ENTRANCE_SAME_NAME_METERS && sameName(entrance, parking));
    });
    if (!represented) result.push(entrance);
  }
  return result;
}

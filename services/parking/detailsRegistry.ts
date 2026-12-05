import { OsmParking } from '../../types/parking';
import { getCachedParking } from '../../hooks/useMapParkings';

// Navigation params stay small (an id); the screen recalls the full parking
// snapshot from here, or from the map cache.
const remembered = new Map<string, OsmParking>();
const MAX_REMEMBERED = 50;

export function rememberParking(parking: OsmParking): void {
  remembered.delete(parking.id);
  remembered.set(parking.id, parking);
  if (remembered.size > MAX_REMEMBERED) {
    const oldest = remembered.keys().next().value;
    if (oldest !== undefined) remembered.delete(oldest);
  }
}

export function recallParking(id: string): OsmParking | null {
  return remembered.get(id) ?? getCachedParking(id);
}

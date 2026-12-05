import { addSearchZone, bboxContains, pointInZones } from '../utils/searchZones';
import { MAX_SEARCH_ZONES } from '../constants/mapUx';
import { BBox, LatLng } from '../types/parking';

const box = (south: number, west: number, size = 0.01): BBox => ({ south, west, north: south + size, east: west + size });
const centre = (b: BBox): LatLng => ({ latitude: (b.south + b.north) / 2, longitude: (b.west + b.east) / 2 });

describe('searched map areas', () => {
  it('an area already covered changes nothing; a larger one replaces what it covers', () => {
    const big = box(36.7, -4.45, 0.05);
    const small = box(36.71, -4.44);
    expect(addSearchZone([big], small, 10)).toEqual([big]);
    expect(addSearchZone([small], big, 10)).toEqual([big]);
    expect(bboxContains(big, small)).toBe(true);
  });

  it('every earlier area stays shown, however many searches follow the cap', () => {
    let zones: BBox[] = [];
    const searched: BBox[] = [];
    // A walk across Málaga: far more searches than the cap.
    for (let i = 0; i < MAX_SEARCH_ZONES * 3; i++) {
      const next = box(36.68 + (i % 9) * 0.02, -4.48 + Math.floor(i / 9) * 0.02);
      searched.push(next);
      zones = addSearchZone(zones, next, MAX_SEARCH_ZONES);
      expect(zones.length).toBeLessThanOrEqual(MAX_SEARCH_ZONES);
    }
    for (const area of searched) expect(pointInZones(centre(area), zones)).toBe(true);
  });

  it('merges the closest zones first and keeps far ones apart', () => {
    const a = box(36.70, -4.42);
    const b = box(36.70, -4.408); // right next to a
    const far = box(37.5, -3.0);
    const zones = addSearchZone([a, far], b, 2);
    expect(zones).toHaveLength(2);
    expect(zones).toContainEqual(far);
    expect(pointInZones(centre(a), zones) && pointInZones(centre(b), zones)).toBe(true);
  });

  it('nothing searched → nothing shown', () => {
    expect(pointInZones({ latitude: 36.72, longitude: -4.42 }, [])).toBe(false);
  });
});

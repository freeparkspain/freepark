import { BBox, LatLng, OsmParking } from '../types/parking';
import { MAX_ZONE_OVERLAYS_MEDIUM, OVERLAYS_PER_LINE } from '../constants/parkingLod';
import { selectParkingsForViewport, zoneOverlayCost } from '../utils/parkingRenderBudget';

const VIEW: BBox = { south: 36.71, west: -4.43, north: 36.73, east: -4.41 };
const SQUARE_M = 0.0002;

function ring(latitude: number, longitude: number): LatLng[] {
  return [
    { latitude, longitude },
    { latitude: latitude + SQUARE_M, longitude },
    { latitude: latitude + SQUARE_M, longitude: longitude + SQUARE_M },
    { latitude, longitude: longitude + SQUARE_M },
    { latitude, longitude },
  ];
}

function area(id: string, latitude: number, longitude: number): OsmParking {
  return { id, position: { latitude, longitude }, polygon: ring(latitude, longitude), polyline: null, tags: {} };
}

function street(id: string, latitude: number, longitude: number, sides: string): OsmParking {
  return {
    id,
    position: { latitude, longitude },
    polygon: null,
    polyline: [{ latitude, longitude }, { latitude: latitude + SQUARE_M, longitude }],
    tags: { __parking_geometry: 'street', __parking_sides: sides },
  };
}

/** n parkings on a grid inside the strict view. */
function gridOf(n: number, make: (id: string, lat: number, lon: number) => OsmParking): OsmParking[] {
  const side = Math.ceil(Math.sqrt(n));
  const out: OsmParking[] = [];
  for (let i = 0; i < n; i += 1) {
    const row = Math.floor(i / side);
    const col = i % side;
    out.push(make(
      `p${i}`,
      VIEW.south + ((row + 0.5) / side) * (VIEW.north - VIEW.south) * 0.9,
      VIEW.west + ((col + 0.5) / side) * (VIEW.east - VIEW.west) * 0.9,
    ));
  }
  return out;
}

describe('zone overlay cost (what ZoneOutline really mounts)', () => {
  it('an area is one polygon as a zone, one line (2 overlays) in "Lines"', () => {
    const p = area('a', 36.72, -4.42);
    expect(zoneOverlayCost(p, 'area')).toBe(1);
    expect(zoneOverlayCost(p, 'line')).toBe(OVERLAYS_PER_LINE);
  });

  it('a kerb line costs 2 overlays per side', () => {
    expect(zoneOverlayCost(street('s', 36.72, -4.42, 'left'), 'area')).toBe(OVERLAYS_PER_LINE);
    expect(zoneOverlayCost(street('s', 36.72, -4.42, 'both'), 'line')).toBe(2 * OVERLAYS_PER_LINE);
    // No side tag: drawn once along the centre line.
    expect(zoneOverlayCost(street('s', 36.72, -4.42, ''), 'area')).toBe(OVERLAYS_PER_LINE);
  });
});

describe('the render budget counts overlays', () => {
  it('Lines mode stays within the overlay budget and reports the in-view rest', () => {
    const parkings = gridOf(800, area);
    const asLines = selectParkingsForViewport(parkings, VIEW, {
      padRatio: 0, budget: MAX_ZONE_OVERLAYS_MEDIUM, costOf: (p) => zoneOverlayCost(p, 'line'),
    });
    const overlays = asLines.items.reduce((sum, p) => sum + zoneOverlayCost(p, 'line'), 0);
    expect(overlays).toBeLessThanOrEqual(MAX_ZONE_OVERLAYS_MEDIUM);
    expect(asLines.items).toHaveLength(MAX_ZONE_OVERLAYS_MEDIUM / OVERLAYS_PER_LINE);
    expect(asLines.hiddenInView).toBe(800 - asLines.items.length);
  });

  it('the same parkings as zones (1 polygon each) all fit', () => {
    const parkings = gridOf(800, area);
    const asZones = selectParkingsForViewport(parkings, VIEW, {
      padRatio: 0, budget: MAX_ZONE_OVERLAYS_MEDIUM, costOf: (p) => zoneOverlayCost(p, 'area'),
    });
    expect(asZones.items).toHaveLength(800);
    expect(asZones.hiddenInView).toBe(0);
  });

  it('two-sided kerbs count 4 each', () => {
    const parkings = gridOf(300, (id, lat, lon) => street(id, lat, lon, 'both'));
    const picked = selectParkingsForViewport(parkings, VIEW, {
      padRatio: 0, budget: MAX_ZONE_OVERLAYS_MEDIUM, costOf: (p) => zoneOverlayCost(p, 'area'),
    });
    expect(picked.items).toHaveLength(Math.floor(MAX_ZONE_OVERLAYS_MEDIUM / (2 * OVERLAYS_PER_LINE)));
    expect(picked.hiddenInView).toBe(300 - picked.items.length);
  });
});

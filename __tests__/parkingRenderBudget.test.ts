import { BBox, LatLng, OsmParking } from '../types/parking';
import {
  CLUSTER_INDEX_MAX_ZOOM,
  CLUSTER_MAX_ZOOM,
  MAX_POINT_MARKERS,
  MAX_ZONE_OVERLAYS_HIGH,
  MAX_ZONE_OVERLAYS_MEDIUM,
  zoneRenderBudget,
} from '../constants/parkingLod';
import { parkingExtent, pointExtent, selectParkingsForViewport } from '../utils/parkingRenderBudget';
import { queryClustersWithinBudget } from '../utils/parkingCluster';

const VIEW: BBox = { south: 36.71, west: -4.43, north: 36.73, east: -4.41 };

function parking(id: string, latitude: number, longitude: number, polyline: LatLng[] | null = null): OsmParking {
  return { id, position: { latitude, longitude }, polygon: null, polyline, tags: {} };
}

/** n parkings on a grid filling `box`. */
function grid(prefix: string, box: BBox, n: number): OsmParking[] {
  const side = Math.ceil(Math.sqrt(n));
  const out: OsmParking[] = [];
  for (let i = 0; i < n; i += 1) {
    const row = Math.floor(i / side);
    const col = i % side;
    out.push(parking(
      `${prefix}${i}`,
      box.south + ((row + 0.5) / side) * (box.north - box.south),
      box.west + ((col + 0.5) / side) * (box.east - box.west),
    ));
  }
  return out;
}

describe('render budgets', () => {
  it('fit a dense city view at the zoom where zones appear (Málaga Centro ~650 in the zone margin)', () => {
    // Budgets count native overlays (~1 per Centro zone as areas).
    expect(MAX_ZONE_OVERLAYS_MEDIUM).toBeGreaterThanOrEqual(800);
    expect(MAX_ZONE_OVERLAYS_MEDIUM).toBeLessThanOrEqual(1_000);
    expect(zoneRenderBudget('medium').overlays).toBe(MAX_ZONE_OVERLAYS_MEDIUM);
    expect(zoneRenderBudget('high').overlays).toBe(MAX_ZONE_OVERLAYS_HIGH);
    expect(zoneRenderBudget('medium').dots).toBe(MAX_POINT_MARKERS);
  });
});

describe('selectParkingsForViewport', () => {
  it('returns everything in view + margin, in input order, when under budget', () => {
    const inside = parking('in', 36.72, -4.42);
    const margin = parking('margin', 36.731, -4.42);   // just above the view, inside a 15% margin
    const outside = parking('out', 36.80, -4.42);
    const result = selectParkingsForViewport([margin, outside, inside], VIEW, { padRatio: 0.15, budget: 10 });
    expect(result.items).toEqual([margin, inside]);
    expect(result.hiddenInView).toBe(0);
  });

  it('draws a long line crossing the view even when its centre point is off-screen', () => {
    const line = parking('long-street', 36.80, -4.42, [
      { latitude: 36.70, longitude: -4.42 },
      { latitude: 36.90, longitude: -4.42 },
    ]);
    expect(selectParkingsForViewport([line], VIEW, { padRatio: 0, budget: 10 }).items).toEqual([line]);
    // As a point (markers) it is outside.
    expect(selectParkingsForViewport([line], VIEW, { padRatio: 0, budget: 10, extentOf: pointExtent }).items).toEqual([]);
  });

  it('over budget: the strict viewport wins over the margin, nearest the centre first', () => {
    const inView = grid('in', VIEW, 50);
    const ring = grid('ring', { south: 36.731, west: -4.43, north: 36.732, east: -4.41 }, 50);
    const result = selectParkingsForViewport([...ring, ...inView], VIEW, { padRatio: 0.15, budget: 60 });
    expect(result.items).toHaveLength(60);
    expect(inView.every((p) => result.items.includes(p))).toBe(true);
    expect(result.hiddenInView).toBe(0);
  });

  it('reports how many in-view parkings did not fit, keeping the central ones', () => {
    const inView = grid('in', VIEW, 100);
    const result = selectParkingsForViewport(inView, VIEW, { padRatio: 0, budget: 40 });
    expect(result.items).toHaveLength(40);
    expect(result.hiddenInView).toBe(60);
    const centre = { latitude: 36.72, longitude: -4.42 };
    const lonScale = Math.cos((centre.latitude * Math.PI) / 180); // ground distance, like the selector
    const dist = (p: OsmParking) => Math.hypot(
      p.position.latitude - centre.latitude,
      (p.position.longitude - centre.longitude) * lonScale,
    );
    const keptMax = Math.max(...result.items.map(dist));
    const droppedMin = Math.min(...inView.filter((p) => !result.items.includes(p)).map(dist));
    expect(keptMax).toBeLessThanOrEqual(droppedMin + 1e-12);
  });

  it('a Málaga-Centro-sized zone view (~650 shapes in the margin) is drawn completely', () => {
    // Fills the view plus its 15% margin.
    const dense = grid('z', { south: 36.708, west: -4.432, north: 36.732, east: -4.408 }, 650);
    const result = selectParkingsForViewport(dense, VIEW, { padRatio: 0.15, budget: MAX_ZONE_OVERLAYS_MEDIUM });
    expect(result.items).toHaveLength(650);
    expect(result.hiddenInView).toBe(0);
  });

  it('caches extents per parking object', () => {
    const p = parking('a', 36.72, -4.42, [{ latitude: 36.70, longitude: -4.42 }, { latitude: 36.74, longitude: -4.41 }]);
    expect(parkingExtent(p)).toBe(parkingExtent(p));
    expect(parkingExtent(p)).toEqual({ south: 36.70, west: -4.42, north: 36.74, east: -4.41 });
  });
});

describe('queryClustersWithinBudget', () => {
  const options = { clusterMaxZoom: CLUSTER_MAX_ZOOM, indexMaxZoom: CLUSTER_INDEX_MAX_ZOOM, budget: 5 };

  it('clusters normally at/below the cluster max zoom', () => {
    const queried: number[] = [];
    const result = queryClustersWithinBudget(12, (z) => { queried.push(z); return [1, 2, 3, 4, 5, 6, 7]; }, options);
    expect(result.zoom).toBe(12);
    expect(queried).toEqual([12]);
  });

  it('above it returns individual parkings when they fit the budget', () => {
    const result = queryClustersWithinBudget(14, () => [1, 2, 3], options);
    expect(result.zoom).toBe(CLUSTER_INDEX_MAX_ZOOM + 1);
  });

  it('a too-dense view falls back to the FINEST clustering that fits, never dropping items', () => {
    const counts: Record<number, number> = { 17: 9, 16: 7, 15: 4, 14: 2 };
    const queried: number[] = [];
    const result = queryClustersWithinBudget(14, (z) => {
      queried.push(z);
      return Array.from({ length: counts[z] }, (_, i) => i);
    }, options);
    expect(result.zoom).toBe(15);
    expect(queried).toEqual([17, 16, 15]);
  });
});

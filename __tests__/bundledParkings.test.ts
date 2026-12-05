import { parseParkingSnapshot, planSnapshotMerge, snapshotParkingsIn } from '../services/parking/bundledParkings';
import { OsmParking } from '../types/parking';

const GENERATED = '2026-11-02T10:00:00Z';
const GENERATED_MS = Date.parse(GENERATED);

const file = {
  version: 1,
  city: 'malaga',
  generatedAt: GENERATED,
  source: 'OpenStreetMap contributors, via the Overpass API',
  licence: 'ODbL-1.0',
  tiles: [{ south: 36.71, west: -4.43, north: 36.73, east: -4.41 }],
  elements: [
    {
      type: 'way', id: 1, tags: { amenity: 'parking', parking: 'surface' },
      geometry: [
        { lat: 36.7200, lon: -4.4200 }, { lat: 36.7200, lon: -4.4190 },
        { lat: 36.7195, lon: -4.4190 }, { lat: 36.7200, lon: -4.4200 },
      ],
    },
    {
      type: 'way', id: 2, tags: { highway: 'residential', 'parking:both': 'lane', name: 'Calle Larios' },
      geometry: [{ lat: 36.7210, lon: -4.4210 }, { lat: 36.7220, lon: -4.4210 }],
    },
    { type: 'node', id: 3, lat: 36.7290, lon: -4.4110, tags: { amenity: 'parking', parking: 'underground' } },
  ],
};

describe('bundled OpenStreetMap snapshot', () => {
  it('parses with the live parser, keeps shapes and dates every item honestly', () => {
    const snapshot = parseParkingSnapshot(file);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.parkings).toHaveLength(3);
    expect(snapshot!.parkings.every((p) => p.fetchedAt === GENERATED_MS)).toBe(true);
    expect(snapshot!.parkings.find((p) => p.id.endsWith('1'))?.polygon).toHaveLength(4);
    expect(snapshot!.parkings.some((p) => (p.polyline?.length ?? 0) >= 2)).toBe(true);
  });

  it('rejects unusable files instead of showing invented data', () => {
    expect(parseParkingSnapshot(null)).toBeNull();
    expect(parseParkingSnapshot({ ...file, version: 2 })).toBeNull();
    expect(parseParkingSnapshot({ ...file, generatedAt: 'yesterday' })).toBeNull();
    expect(parseParkingSnapshot({ ...file, tiles: [] })).toBeNull();
  });

  it('answers a viewport and says whether it covers it', () => {
    const snapshot = parseParkingSnapshot(file)!;
    const inside = snapshotParkingsIn(snapshot, { south: 36.715, west: -4.425, north: 36.725, east: -4.415 });
    expect(inside.covers).toBe(true);
    expect(inside.items).toHaveLength(2);
    const outside = snapshotParkingsIn(snapshot, { south: 36.60, west: -4.60, north: 36.62, east: -4.58 });
    expect(outside).toEqual({ items: [], covers: false });
  });

  it('never overwrites newer live data; only adds what is missing and fills missing shapes', () => {
    const snapshot = parseParkingSnapshot(file)!;
    const [area, street] = snapshot.parkings;
    const live: OsmParking = { ...area, polygon: null, polyline: null, fetchedAt: GENERATED_MS + 60_000 };
    const stale: OsmParking = { ...street, polyline: null, fetchedAt: GENERATED_MS - 86_400_000 };
    const cache = new Map([[live.id, live], [stale.id, stale]]);
    const plan = planSnapshotMerge((id) => cache.get(id), snapshot.parkings, GENERATED_MS);
    expect(plan.fillGeometry.map((p) => p.id)).toEqual([area.id]);
    expect(plan.add.map((p) => p.id)).toEqual([street.id, snapshot.parkings[2].id]);
  });
});

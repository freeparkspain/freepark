import { OsmParking } from '../types/parking';
import {
  EvictionCandidate,
  MAX_MEMORY_PARKINGS,
  MAX_PERSISTED_PARKINGS,
  ParkingCacheEntry,
  encodeParkingCache,
  nearestEntries,
  planMemoryEviction,
  pruneCoverage,
} from '../services/cache/parkingCacheModel';

const NOW = 2_000_000_000_000;
const CENTRE = { latitude: 36.72, longitude: -4.42 };

function candidate(id: string, latitude: number, longitude: number, extra: Partial<EvictionCandidate> = {}): EvictionCandidate {
  return { id, position: { latitude, longitude }, updatedAt: NOW, ...extra };
}

function parking(id: string, latitude: number, longitude: number): OsmParking {
  return { id, position: { latitude, longitude }, polygon: null, polyline: null, tags: { amenity: 'parking' } };
}

describe('cache limits', () => {
  it('hold a whole city with room to spare (bundled snapshot ~4 900 is not counted)', () => {
    expect(MAX_MEMORY_PARKINGS).toBeGreaterThanOrEqual(6_000);
    expect(MAX_PERSISTED_PARKINGS).toBeGreaterThanOrEqual(3_000);
  });
});

describe('planMemoryEviction', () => {
  it('evicts nothing under the limit', () => {
    expect(planMemoryEviction([candidate('a', 36.72, -4.42)], 1, CENTRE)).toEqual([]);
  });

  it('evicts the parkings farthest from the current view, not by timestamp', () => {
    // One batch shares a timestamp — the old code then evicted arbitrarily.
    const candidates = [
      candidate('far', 36.80, -4.42),
      candidate('near', 36.7201, -4.4201),
      candidate('mid', 36.75, -4.42),
    ];
    expect(planMemoryEviction(candidates, 2, CENTRE)).toEqual(['far']);
    expect(planMemoryEviction(candidates, 1, CENTRE).sort()).toEqual(['far', 'mid']);
  });

  it('scales longitude by latitude, so "far" means far on the ground', () => {
    // 0.02° of longitude at 36.7° N is ~1.8 km; 0.02° of latitude is ~2.2 km.
    const candidates = [candidate('east', 36.72, -4.40), candidate('north', 36.74, -4.42)];
    expect(planMemoryEviction(candidates, 1, CENTRE)).toEqual(['north']);
  });

  it('never evicts bundled-snapshot parkings and does not count them against the limit', () => {
    const candidates = [
      candidate('bundled-far', 37.5, -4.42, { bundled: true }),
      candidate('bundled-far-2', 37.6, -4.42, { bundled: true }),
      candidate('live-near', 36.72, -4.42),
      candidate('live-far', 36.9, -4.42),
    ];
    expect(planMemoryEviction(candidates, 2, CENTRE)).toEqual([]);
    expect(planMemoryEviction(candidates, 1, CENTRE)).toEqual(['live-far']);
  });

  it('keeps the batch that was just loaded even when it is far away', () => {
    const candidates = [candidate('old-near', 36.72, -4.42), candidate('fresh-far', 36.9, -4.42)];
    expect(planMemoryEviction(candidates, 1, CENTRE, new Set(['fresh-far']))).toEqual(['old-near']);
  });

  it('without a known view, evicts the oldest first', () => {
    const candidates = [
      candidate('old', 36.72, -4.42, { updatedAt: NOW - 10 }),
      candidate('new', 36.9, -4.42, { updatedAt: NOW }),
    ];
    expect(planMemoryEviction(candidates, 1, null)).toEqual(['old']);
  });
});

describe('pruneCoverage', () => {
  const a = { bounds: { south: 36.7, west: -4.43, north: 36.73, east: -4.41 }, fetchedAt: NOW };
  const b = { bounds: { south: 36.8, west: -4.43, north: 36.83, east: -4.41 }, fetchedAt: NOW };

  it('forgets only rectangles that contained an evicted parking', () => {
    expect(pruneCoverage([a, b], [{ latitude: 36.81, longitude: -4.42 }])).toEqual([a]);
  });

  it('keeps everything when nothing was evicted', () => {
    expect(pruneCoverage([a, b], [])).toEqual([a, b]);
  });
});

describe('persistence keeps what is near the view', () => {
  it('nearestEntries orders nearest-first and dedupes by id (newest version wins)', () => {
    const entries: ParkingCacheEntry[] = [
      { parking: parking('far', 36.9, -4.42), updatedAt: NOW },
      { parking: parking('near', 36.72, -4.42), updatedAt: NOW - 5 },
      { parking: parking('near', 36.7201, -4.42), updatedAt: NOW },
    ];
    const kept = nearestEntries(entries, 10, CENTRE);
    expect(kept.map((e) => e.parking.id)).toEqual(['near', 'far']);
    expect(kept[0].updatedAt).toBe(NOW);
    expect(nearestEntries(entries, 1, CENTRE).map((e) => e.parking.id)).toEqual(['near']);
  });

  it('encodeParkingCache with an anchor drops the farthest and keeps unrelated coverage', () => {
    const entries: ParkingCacheEntry[] = Array.from({ length: MAX_PERSISTED_PARKINGS + 1 }, (_, i) => ({
      // Index 0 is the NEWEST but the farthest away: distance wins.
      parking: i === 0 ? parking('w-far', 36.9, -4.42) : parking(`w${i}`, 36.72, -4.42),
      updatedAt: NOW - i,
    }));
    const farArea = { bounds: { south: 36.85, west: -4.45, north: 36.95, east: -4.40 }, fetchedAt: NOW };
    const nearArea = { bounds: { south: 36.71, west: -4.43, north: 36.73, east: -4.41 }, fetchedAt: NOW };
    const parsed = JSON.parse(encodeParkingCache({ entries, coverage: [farArea, nearArea] }, NOW, CENTRE));
    const ids: string[] = parsed.entries.map((e: ParkingCacheEntry) => e.parking.id);
    expect(ids).toHaveLength(MAX_PERSISTED_PARKINGS);
    expect(ids).not.toContain('w-far');
    expect(parsed.coverage).toEqual([nearArea]);
  });
});

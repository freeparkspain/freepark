import { decodeParkingCache, encodeParkingCache, MAX_CACHE_JSON_CHARS, PARKING_CACHE_VERSION, ParkingCacheEntry } from '../services/cache/parkingCacheModel';
import { classifyOsmTags } from '../shared/parking/osmClassifier';
import { buildOsmObservation } from '../shared/parking/osmObservation';
import { resolveFeeStatus } from '../shared/parking/resolver';
import { OsmParking } from '../types/parking';

const NOW = Date.parse('2026-10-12T10:00:00Z');

function heavyParking(index: number): OsmParking {
  const tags = { amenity: 'parking', fee: 'yes', 'fee:conditional': 'no @ (Mo-Fr 20:00-09:00; Sa,Su)', name: `Parking ${index}` };
  const observation = buildOsmObservation({ osmId: `w${index}`, tags, fetchedAt: new Date(NOW).toISOString(), observedAt: null }, NOW, classifyOsmTags(tags, NOW));
  const ring = Array.from({ length: 40 }, (_, k) => ({ latitude: 36.7 + index * 1e-4 + k * 1e-5, longitude: -4.42 + k * 1e-5 }));
  ring.push(ring[0]);
  return {
    id: `uuid-${index}`,
    position: ring[0],
    polygon: ring,
    polyline: null,
    tags: { name: `Parking ${index}` },
    fee: resolveFeeStatus([observation], [], { nowMs: NOW }),
    dataSource: 'backend',
    osmRef: `w${index}`,
    fetchedAt: NOW,
  };
}

describe('persisted cache budget with server fee details', () => {
  it('stays under the size cap, keeps the newest entries, and is fast', () => {
    const entries: ParkingCacheEntry[] = Array.from({ length: 1_500 }, (_, i) => ({ parking: heavyParking(i), updatedAt: NOW - i * 1_000 }));
    const started = Date.now();
    const json = encodeParkingCache({ entries, coverage: [] }, NOW);
    const elapsed = Date.now() - started;
    expect(json.length).toBeLessThanOrEqual(MAX_CACHE_JSON_CHARS);
    expect(elapsed).toBeLessThan(2_000);

    const decoded = decodeParkingCache(json, NOW);
    expect(decoded.corrupt).toBe(false);
    const ids = decoded.snapshot.entries.map((e) => e.parking.id);
    expect(ids[0]).toBe('uuid-0'); // newest kept
    // Fee details survive the round trip and still validate.
    expect(decoded.snapshot.entries[0].parking.fee?.status).toBe('conditional');
  });

  it('a corrupt cached fee drops that entry instead of reaching the UI', () => {
    const good = heavyParking(1);
    const bad = { ...heavyParking(2), fee: { status: 'free-ish' } };
    const json = JSON.stringify({ version: PARKING_CACHE_VERSION, savedAt: NOW, coverage: [], entries: [
      { parking: good, updatedAt: NOW }, { parking: bad, updatedAt: NOW },
    ] });
    const decoded = decodeParkingCache(json, NOW);
    expect(decoded.snapshot.entries.map((e) => e.parking.id)).toEqual(['uuid-1']);
    expect(decoded.needsRewrite).toBe(true);
  });
});

describe('stripped zone shapes are fetched again', () => {
  it('an area whose shapes were dropped to fit the budget no longer counts as loaded with geometry', () => {
    const entries: ParkingCacheEntry[] = Array.from({ length: 1_500 }, (_, i) => ({ parking: heavyParking(i), updatedAt: NOW - i * 1_000 }));
    const bounds = { south: 36.7, west: -4.43, north: 36.9, east: -4.41 };
    const decoded = decodeParkingCache(encodeParkingCache({ entries, coverage: [{ bounds, fetchedAt: NOW, geometry: true }] }, NOW), NOW);
    const stripped = decoded.snapshot.entries.some((e) => e.parking.polygon === null);
    expect(stripped).toBe(true);
    for (const c of decoded.snapshot.coverage) expect(c.geometry).toBeUndefined();
  });
});

import { OsmParking } from '../types/parking';
import {
  CachedEntryState,
  ParkingCacheEntry,
  osmTwinsReplacedBy,
  restoredEntryWins,
} from '../services/cache/parkingCacheModel';

const SNAPSHOT_AT = 1_900_000_000_000;
const HOUR_MS = 3_600_000;

function parking(id: string, extra: Partial<OsmParking> = {}): OsmParking {
  return {
    id,
    position: { latitude: 36.72, longitude: -4.42 },
    polygon: null,
    polyline: null,
    tags: { amenity: 'parking' },
    ...extra,
  };
}

function entry(p: OsmParking, updatedAt: number): ParkingCacheEntry {
  return { parking: p, updatedAt };
}

describe('restoring the persisted cache after the bundled snapshot was merged', () => {
  // The race: the first viewport load merges the bundle, THEN AsyncStorage
  // hydration restores the saved live data. Bundled items carry the snapshot
  // date, so the newer live record must win.
  const bundledState: CachedEntryState = { updatedAt: SNAPSHOT_AT, bundled: true };

  it('a live record fetched after the snapshot replaces the bundled copy', () => {
    const live = entry(parking('way/1', { fetchedAt: SNAPSHOT_AT + HOUR_MS }), SNAPSHOT_AT + HOUR_MS);
    expect(restoredEntryWins(bundledState, live, SNAPSHOT_AT)).toBe(true);
  });

  it('wins even when the bundled copy was merged later in wall-clock time', () => {
    // Old bug: bundled merged with updatedAt = Date.now() beat the saved record.
    const mergedNow: CachedEntryState = { updatedAt: SNAPSHOT_AT + 10 * HOUR_MS, bundled: true };
    const live = entry(parking('way/1', { fetchedAt: SNAPSHOT_AT + HOUR_MS }), SNAPSHOT_AT + HOUR_MS);
    expect(restoredEntryWins(mergedNow, live, SNAPSHOT_AT)).toBe(true);
  });

  it('a record older than the snapshot does not replace it', () => {
    const old = entry(parking('way/1', { fetchedAt: SNAPSHOT_AT - HOUR_MS }), SNAPSHOT_AT - HOUR_MS);
    expect(restoredEntryWins(bundledState, old, SNAPSHOT_AT)).toBe(false);
  });

  it('falls back to updatedAt when the record has no fetch time', () => {
    const live = entry(parking('way/1'), SNAPSHOT_AT + HOUR_MS);
    expect(restoredEntryWins(bundledState, live, SNAPSHOT_AT)).toBe(true);
  });

  it('live data loaded this session is not overwritten by an older saved copy', () => {
    const session: CachedEntryState = { updatedAt: SNAPSHOT_AT + 2 * HOUR_MS, bundled: false };
    const saved = entry(parking('way/1', { fetchedAt: SNAPSHOT_AT + HOUR_MS }), SNAPSHOT_AT + HOUR_MS);
    expect(restoredEntryWins(session, saved, SNAPSHOT_AT)).toBe(false);
  });

  it('anything restores into an empty slot', () => {
    expect(restoredEntryWins(null, entry(parking('way/1'), 1), SNAPSHOT_AT)).toBe(true);
  });

  it('a restored server record hides its OSM twin', () => {
    const server = entry(parking('uuid-1', { dataSource: 'backend', osmRef: 'way/1' }), SNAPSHOT_AT);
    const osm = entry(parking('way/2'), SNAPSHOT_AT);
    expect(osmTwinsReplacedBy([server, osm])).toEqual(['way/1']);
  });
});

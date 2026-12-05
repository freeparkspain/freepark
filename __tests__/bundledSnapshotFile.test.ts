import { parseParkingSnapshot } from '../services/parking/bundledParkings';

/**
 * Guards the GENERATED snapshot file itself (data/osm/malaga-parking.json),
 * which .github/workflows/osm-snapshot.yml rebuilds every month: it must still
 * parse with the app's live parser, be dated by the OSM data (never in the
 * future) and hold a plausible number of parkings. The parser logic itself is
 * covered with small fixtures in bundledParkings.test.ts.
 */
// `require` + unknown, as in getBundledSnapshot(): typing the 2 MB JSON would
// slow down tsc for nothing.
const file: unknown = require('../data/osm/malaga-parking.json');

/** Far below today's ~5 200 elements; catches an empty or truncated rebuild. */
const MIN_PARKINGS = 1000;

describe('bundled Málaga snapshot file', () => {
  it('parses with the app parser and holds a plausible number of parkings', () => {
    const snapshot = parseParkingSnapshot(file);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.parkings.length).toBeGreaterThan(MIN_PARKINGS);
    expect(snapshot!.tiles.length).toBeGreaterThan(0);
  });

  it('is dated by the OSM data and not in the future', () => {
    const snapshot = parseParkingSnapshot(file);
    expect(snapshot!.generatedAtMs).toBeLessThanOrEqual(Date.now());
  });

  it('keeps the ODbL attribution', () => {
    const licence = (file as { licence?: unknown }).licence;
    expect(typeof licence === 'string' && licence.includes('ODbL')).toBe(true);
  });
});

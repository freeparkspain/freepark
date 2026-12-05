import * as fs from 'fs';
import * as path from 'path';
import {
  polylineLengthMeters,
  quantizeRouteProgress,
  splitRouteAtProgress,
  trimRouteAhead,
} from '../navigation/services/routeProgress';
import { buildRouteIndex } from '../navigation/services/routeMatcher';
import { ROUTE_TRIM_CONFIG } from '../constants/navigation';
import { NAV_ROUTE_STYLE, NAV_ROUTE_Z } from '../constants/navigationTheme';
import { LatLng } from '../types/parking';
import { haversineDistance } from '../utils/geo';

const M_PER_DEG_LAT = 111_320;
const M_PER_DEG_LON = M_PER_DEG_LAT * Math.cos((40 * Math.PI) / 180);
const east = (meters: number, northMeters = 0): LatLng => ({
  latitude: 40 + northMeters / M_PER_DEG_LAT,
  longitude: meters / M_PER_DEG_LON,
});

// Detailed matching route: a vertex every 25 m along 1 km eastwards.
const detailed: LatLng[] = Array.from({ length: 41 }, (_, i) => east(i * 25));
const detailedIndex = buildRouteIndex(detailed);

describe('splitRouteAtProgress', () => {
  it('cuts ON the route at the given progress', () => {
    const s = splitRouteAtProgress(detailedIndex, 310);
    const cut = s.completed[s.completed.length - 1];
    expect(s.remaining[0]).toEqual(cut);
    expect(haversineDistance(cut, east(310))).toBeLessThan(0.5);
    expect(polylineLengthMeters(s.completed)).toBeCloseTo(310, 0);
  });

  it('keeps the route identity when nothing is travelled yet', () => {
    expect(splitRouteAtProgress(detailedIndex, null)).toEqual({ completed: [], remaining: detailed });
    expect(splitRouteAtProgress(detailedIndex, null).remaining).toBe(detailed);
    expect(splitRouteAtProgress(detailedIndex, 0).completed).toEqual([]);
  });
});

describe('quantizeRouteProgress (no native updates while standing still)', () => {
  const step = ROUTE_TRIM_CONFIG.minUpdateMeters;
  it('keeps the same cut for small progress changes inside one step', () => {
    expect(quantizeRouteProgress(100.2, step)).toBe(quantizeRouteProgress(100 + step - 0.3, step));
  });
  it('rounds DOWN so the drawn line never starts ahead of the car', () => {
    for (const p of [3, 47.9, 123.4, 999.99]) {
      const q = quantizeRouteProgress(p, step)!;
      expect(q).toBeLessThanOrEqual(p);
      expect(p - q).toBeLessThan(step);
    }
  });
  it('moves the cut after a step', () => {
    expect(quantizeRouteProgress(100 + step, step)).toBeGreaterThan(quantizeRouteProgress(100, step)!);
  });
  it('maps "no progress" to null (whole route drawn)', () => {
    expect(quantizeRouteProgress(null, step)).toBeNull();
    expect(quantizeRouteProgress(0, step)).toBeNull();
    expect(quantizeRouteProgress(Number.NaN, step)).toBeNull();
  });
});

describe('trimRouteAhead — only the part ahead of the car is drawn', () => {
  // Simplified render line: just the ends plus one middle vertex.
  const render = [east(0), east(500), east(1_000)];
  const renderIndex = buildRouteIndex(render);

  it('starts at the car and contains nothing behind it', () => {
    const split = splitRouteAtProgress(detailedIndex, 620);
    const car = split.completed[split.completed.length - 1];
    const ahead = trimRouteAhead(renderIndex, car, polylineLengthMeters(split.completed), ROUTE_TRIM_CONFIG);
    expect(haversineDistance(ahead[0], east(620))).toBeLessThan(1.5); // east() is a flat-earth model
    expect(ahead).toHaveLength(2);
    expect(ahead[1]).toEqual(east(1_000));
    for (const p of ahead) expect(p.longitude).toBeGreaterThanOrEqual(car.longitude - 1e-9);
  });

  it('draws the whole line (same identity) before any progress', () => {
    expect(trimRouteAhead(renderIndex, null, 0, ROUTE_TRIM_CONFIG)).toBe(render);
    expect(trimRouteAhead(renderIndex, east(0), 0, ROUTE_TRIM_CONFIG)).toBe(render);
  });

  it('collapses to a point at the end (polylines stay mounted with ≥ 2 coordinates)', () => {
    const ahead = trimRouteAhead(renderIndex, east(1_000), 1_000, ROUTE_TRIM_CONFIG);
    expect(ahead.length).toBeGreaterThanOrEqual(2);
    expect(haversineDistance(ahead[0], east(1_000))).toBeLessThan(0.5);
  });

  it('never confuses the two passes of an out-and-back route', () => {
    // Out 500 m east, back 500 m west on a parallel lane 6 m north.
    const outAndBack = [east(0), east(250), east(500), east(500, 6), east(250, 6), east(0, 6)];
    const idx = buildRouteIndex(outAndBack);
    // Car on the way BACK, 50 m from the start (geometrically 6 m from the out leg).
    const travelled = 500 + 6 + 450;
    const car = east(50, 6);
    const ahead = trimRouteAhead(idx, car, travelled, ROUTE_TRIM_CONFIG);
    expect(ahead).toHaveLength(2);
    expect(haversineDistance(ahead[0], car)).toBeLessThan(0.5);
    expect(ahead[1]).toEqual(east(0, 6));
  });

  it('zero-offset out-and-back (U-turn at a roundabout): cuts on the pass the car is on', () => {
    // Out 300 m east and back over IDENTICAL geometry.
    const same = [east(0), east(150), east(300), east(150), east(0)];
    const idx = buildRouteIndex(same);
    const car = east(250);          // on the way back, 50 m after the turn
    const travelled = 300 + 50;
    const ahead = trimRouteAhead(idx, car, travelled, ROUTE_TRIM_CONFIG);
    // Only the rest of the way back — nothing of the out leg behind the car.
    expect(haversineDistance(ahead[0], car)).toBeLessThan(0.5);
    expect(ahead.slice(1)).toEqual([east(150), east(0)]);
    expect(polylineLengthMeters(ahead)).toBeCloseTo(250, -1);
  });

  it('drops a vertex the cut sits exactly on (no doubling back under the arrow)', () => {
    const ahead = trimRouteAhead(renderIndex, east(500), 500, ROUTE_TRIM_CONFIG);
    expect(ahead).toEqual([east(500), east(1_000)]);
  });
});

describe('NavigationRoute rendering contract (Apple Maps + Google Maps)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'components', 'NavigationRoute.tsx'), 'utf8');

  it('draws only the trimmed line ahead — no travelled/"completed" overlay', () => {
    const polylines = src.match(/<Polyline[\s\S]*?\/>/g) ?? [];
    expect(polylines).toHaveLength(3);
    for (const p of polylines) expect(p).toMatch(/coordinates=\{ahead\}/);
    expect(src).not.toMatch(/completedColor|Z\.completed/);
    expect((NAV_ROUTE_STYLE as unknown as Record<string, unknown>).completedColor).toBeUndefined();
    expect((NAV_ROUTE_Z as unknown as Record<string, unknown>).completed).toBeUndefined();
  });

  it('keeps the polylines mounted: no per-polyline keys, no conditional rendering', () => {
    expect(src).not.toMatch(/<Polyline[^>]*\bkey=/);
    expect(src).not.toMatch(/&&\s*\(\s*<Polyline/);
    expect(src).not.toMatch(/\?\s*\(?\s*<Polyline/);
  });

  it('declares the layers bottom-to-top (Apple Maps stacks by update order, ignores zIndex)', () => {
    const casing = src.indexOf('S.casingWidth');
    const main = src.indexOf('S.mainWidth');
    const highlight = src.indexOf('S.highlightWidth');
    expect(casing).toBeLessThan(main);
    expect(main).toBeLessThan(highlight);
  });
});

import * as fs from 'fs';
import * as path from 'path';
import {
  glideStartProgress,
  nextRouteCutProgress,
  resolveCarDisplay,
  withoutRouteVerdict,
} from '../navigation/services/carDisplay';
import { buildRouteIndex } from '../navigation/services/routeMatcher';
import { isStationaryJitter, stationaryMoveThresholdMeters } from '../navigation/services/stationaryFilter';
import { NavigationEngine } from '../navigation/navigationEngine';
import { createSingleFlightProbe } from '../navigation/singleFlightProbe';
import { GpsHealthMonitor, gpsGraceUntilForAppState, gpsVoiceEvent } from '../navigation/gpsHealth';
import { osrmHttpError, buildOsrmRouteUrl, OsrmApiService } from '../services/navigation/osrmApiService';
import { buildValhallaRouteRequest } from '../services/navigation/valhallaApiService';
import { OsrmNavigationRepository } from '../services/navigation/navigationRepository';
import { OsrmRouteResponse } from '../services/navigation/osrmTypes';
import { GPS_HEALTH_CONFIG } from '../constants/tripParking';
import {
  CAR_TRACKING_CONFIG,
  LOCATION_WATCH_CONFIG,
  MIN_SEGMENT_FOR_BEARING_METERS,
  NAVIGATION_CONFIG,
  WRONG_WAY_CONFIG,
  STATIONARY_FILTER_CONFIG,
} from '../constants/navigation';
import { LocationSample, NavigationLocation, NavigationRoute, RouteRequestOptions } from '../types/navigation';
import { LatLng } from '../types/parking';

const M_PER_DEG_LAT = 111_320;
const M_PER_DEG_LON = M_PER_DEG_LAT * Math.cos((40 * Math.PI) / 180);
const east = (meters: number, northMeters = 0): LatLng => ({
  latitude: 40 + northMeters / M_PER_DEG_LAT,
  longitude: meters / M_PER_DEG_LON,
});
const fix = (position: LatLng, speed: number | null, accuracy: number | null = 5): LocationSample => ({
  position, speedMps: speed, accuracyMeters: accuracy, bearingDegrees: null, timestampMs: 1,
});

describe('stopped car: app-level distance filter (item 3)', () => {
  it('ignores sub-accuracy jitter of a stopped car', () => {
    const last = fix(east(100), 0);
    expect(isStationaryJitter(last, fix(east(101.5, 1), 0))).toBe(true);
    expect(isStationaryJitter(last, fix(east(102), null))).toBe(true);
  });
  it('lets real movement through: moving speed, or a move larger than the uncertainty', () => {
    const last = fix(east(100), 0);
    expect(isStationaryJitter(last, fix(east(101), 3))).toBe(false);
    expect(isStationaryJitter(last, fix(east(110), 0))).toBe(false);
    expect(isStationaryJitter(null, fix(east(100), 0))).toBe(false);
  });
  it('scales with accuracy, within bounds', () => {
    const c = STATIONARY_FILTER_CONFIG;
    expect(stationaryMoveThresholdMeters(2)).toBe(c.minMoveMeters);
    expect(stationaryMoveThresholdMeters(16)).toBe(16 * c.accuracyFactor);
    expect(stationaryMoveThresholdMeters(500)).toBe(c.maxMoveMeters);
    expect(stationaryMoveThresholdMeters(null)).toBe(c.minMoveMeters);
  });
  it('slow creeping adds up against the last ACCEPTED fix', () => {
    const accepted = fix(east(100), 0);
    expect(isStationaryJitter(accepted, fix(east(101), 0.3))).toBe(true);
    expect(isStationaryJitter(accepted, fix(east(102), 0.3))).toBe(true);
    expect(isStationaryJitter(accepted, fix(east(104), 0.3))).toBe(false);
  });
  it('useNavigation still records EVERY fix in the GPS monitor before filtering', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'useNavigation.ts'), 'utf8');
    const record = src.indexOf('gpsMonitorRef.current.recordFix(');
    const filter = src.indexOf('isStationaryJitter(lastAcceptedRef.current, sample)');
    expect(record).toBeGreaterThan(0);
    expect(filter).toBeGreaterThan(record);
  });
});

describe('route cut: glide start, monotonic (items 3 + 5)', () => {
  it('cuts where the glide starts, not at the new target (line never peeks ahead of the arrow)', () => {
    expect(nextRouteCutProgress({ previousCut: 90, glideStart: 100, target: 112, teleported: false, allowBackward: false })).toBe(100);
  });
  it('cuts at the target on the first sample or after a teleport', () => {
    expect(nextRouteCutProgress({ previousCut: null, glideStart: null, target: 40, teleported: true, allowBackward: false })).toBe(40);
    expect(nextRouteCutProgress({ previousCut: 100, glideStart: 110, target: 600, teleported: true, allowBackward: false })).toBe(600);
  });
  it('never moves backwards on jitter', () => {
    expect(nextRouteCutProgress({ previousCut: 100, glideStart: 97, target: 95, teleported: false, allowBackward: false })).toBe(100);
  });
  it('follows the car backwards only while driving the wrong way', () => {
    expect(nextRouteCutProgress({ previousCut: 300, glideStart: 290, target: 282, teleported: false, allowBackward: true })).toBe(282);
  });
});

describe('engine projection on identical out-and-back geometry (item 4 support)', () => {
  const pts = [east(0), east(200), east(400), east(200), east(0)];
  const total = 800;
  const route: NavigationRoute = {
    points: pts, totalDistanceMeters: total, totalDurationSeconds: 80,
    steps: [{ instruction: 'Go', maneuverLocation: pts[0], distanceMeters: total, durationSeconds: 0, maneuverType: 'depart', maneuverModifier: null, streetName: null, exit: null }],
  };
  it('keeps progressing on the way back instead of sticking to the out leg', () => {
    const engine = new NavigationEngine(route, NAVIGATION_CONFIG);
    let travelled = 0;
    let anchor = 0;
    for (let x = 0; x <= 400; x += 10) {
      const p = engine.computeProgress(east(x), travelled, null, anchor);
      travelled = p.travelledMeters; anchor = p.matchedAlongMeters;
    }
    for (let x = 390; x >= 200; x -= 10) {
      const p = engine.computeProgress(east(x), travelled, null, anchor);
      travelled = p.travelledMeters; anchor = p.matchedAlongMeters;
    }
    expect(travelled).toBeGreaterThan(590);
    expect(travelled).toBeLessThan(610);
  });
});

describe('OSRM heading fallback (item 6)', () => {
  it('treats only OSRM 400/422 answers as non-recoverable, everything else as transient', () => {
    expect(osrmHttpError(400).recoverable).toBe(false);
    expect(osrmHttpError(422).recoverable).toBe(false);
    expect(osrmHttpError(404).recoverable).toBe(true);
    expect(osrmHttpError(429).recoverable).toBe(true);
    expect(osrmHttpError(502).recoverable).toBe(true);
  });
  it('retries without the bearing when OSRM rejects it (NoSegment → HTTP 400)', async () => {
    const seen: (RouteRequestOptions | undefined)[] = [];
    const api: OsrmApiService = {
      async fetchRoute(_o, _d, _s, options): Promise<OsrmRouteResponse> {
        seen.push(options);
        if (options?.originHeadingDegrees != null) throw osrmHttpError(400);
        return { code: 'NoRoute' };
      },
    };
    await expect(new OsrmNavigationRepository(api).getRoute(east(0), east(100), undefined, { originHeadingDegrees: 90 }))
      .rejects.toThrow();
    expect(seen.map((o) => o?.originHeadingDegrees)).toEqual([90, null]);
  });
});

describe('heading rounding (nit)', () => {
  it('rounds before wrapping: 359.6° → 0, never 360', () => {
    const body = JSON.parse(buildValhallaRouteRequest(
      { baseUrl: 'x', requestTimeoutMs: 1, language: 'en-US' }, east(0), east(100), { originHeadingDegrees: 359.6 },
    ));
    expect(body.locations[0].heading).toBe(0);
    expect(buildOsrmRouteUrl({ baseUrl: 'x', requestTimeoutMs: 1 }, east(0), east(100), { originHeadingDegrees: 359.6 }))
      .toContain('&bearings=0,');
  });
  it('the minimum segment length for a bearing lives in constants', () => {
    expect(MIN_SEGMENT_FOR_BEARING_METERS).toBeGreaterThan(0);
    const src = fs.readFileSync(path.join(__dirname, '..', 'navigation', 'services', 'wrongWay.ts'), 'utf8');
    expect(src).not.toMatch(/const MIN_SEGMENT_FOR_BEARING_METERS/);
  });
});

describe('GPS voice + start/resume (items 7 + 8)', () => {
  const c = GPS_HEALTH_CONFIG;
  it('"restored" has no long cooldown of its own (the monitor pairs it with "lost")', () => {
    expect(gpsVoiceEvent({ status: 'lost', changed: true, speak: 'lost' }, c.lostVoiceCooldownMs))
      .toMatchObject({ key: 'gps-lost', cooldownMs: c.lostVoiceCooldownMs });
    expect(gpsVoiceEvent({ status: 'ok', changed: true, speak: 'restored' }, c.lostVoiceCooldownMs))
      .toMatchObject({ key: 'gps-restored', cooldownMs: 0 });
    expect(gpsVoiceEvent({ status: 'ok', changed: false, speak: null }, c.lostVoiceCooldownMs)).toBeNull();
  });

  it('no "lost" during the resume grace; "lost" afterwards if still silent', () => {
    const m = new GpsHealthMonitor(c);
    m.start(0, 5);
    // App was in the background for a minute; it comes back at t = 60 s.
    m.grantGrace(60_000 + c.resumeLostGraceMs);
    expect(m.evaluate(60_000).status).toBe('ok');
    expect(m.evaluate(60_000 + c.resumeLostGraceMs - 1).status).toBe('ok');
    expect(m.evaluate(60_000 + c.resumeLostGraceMs)).toMatchObject({ status: 'lost', speak: 'lost' });
  });

  it('a fix during the grace keeps everything ok', () => {
    const m = new GpsHealthMonitor(c);
    m.start(0, 5);
    m.grantGrace(60_000 + c.resumeLostGraceMs);
    m.recordFix(61_000, 5, 'watch');
    expect(m.evaluate(60_000 + c.resumeLostGraceMs + 1).status).toBe('ok');
  });

  it('liveness starts right before the watcher, after the (possibly slow) route request', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'useNavigation.ts'), 'utf8');
    const applyInitial = src.indexOf('applyRoute(initial);');
    const start = src.indexOf('gpsMonitorRef.current.start(');
    const watch = src.indexOf('await startWatching(sessionId);');
    expect(applyInitial).toBeGreaterThan(0);
    expect(start).toBeGreaterThan(applyInitial);
    expect(watch).toBeGreaterThan(start);
    expect(src.split('gpsMonitorRef.current.start(').length - 1).toBe(1);
    expect(src).toMatch(/grantGrace\(gpsGraceUntilForAppState\(next, Date\.now\(\), GPS_HEALTH_CONFIG\.resumeLostGraceMs\)\)/);
  });
});

describe('single-flight liveness probe (nit)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('does not start a second native request while the first is still pending', async () => {
    let calls = 0;
    let resolveFix: (v: string) => void = () => undefined;
    const probe = createSingleFlightProbe<string>(() => {
      calls++;
      return new Promise<string>((resolve) => { resolveFix = resolve; });
    }, 1_000, 10_000);

    const first = probe();
    jest.advanceTimersByTime(1_000);
    await expect(first).resolves.toBeNull();     // timed out…
    const second = probe();                       // …but the native call is still pending
    expect(calls).toBe(1);
    resolveFix('fix');
    await expect(second).resolves.toBe('fix');
    const third = probe();                        // finished → a new request is allowed
    expect(calls).toBe(2);
    resolveFix('fix2');
    await expect(third).resolves.toBe('fix2');
  });

  it('a failing request yields null and frees the slot', async () => {
    let calls = 0;
    const probe = createSingleFlightProbe<string>(async () => { calls++; throw new Error('x'); }, 1_000, 10_000);
    await expect(probe()).resolves.toBeNull();
    await expect(probe()).resolves.toBeNull();
    expect(calls).toBe(2);
  });
});

describe('round 2 regressions', () => {
  it('a hung native probe request is abandoned after staleAfterMs (probing is not disabled forever)', async () => {
    jest.useFakeTimers();
    try {
      let clock = 0;
      let calls = 0;
      const probe = createSingleFlightProbe<string>(
        () => { calls++; return new Promise<string>(() => undefined); }, // never settles
        1_000, 3_000, () => clock,
      );
      const a = probe();
      jest.advanceTimersByTime(1_000);
      await expect(a).resolves.toBeNull();
      clock = 2_000;
      const b = probe();                         // still within staleAfterMs → reuse
      expect(calls).toBe(1);
      jest.advanceTimersByTime(1_000);
      await expect(b).resolves.toBeNull();
      clock = 3_000;
      const c = probe();                         // stale → a fresh native request
      expect(calls).toBe(2);
      jest.advanceTimersByTime(1_000);
      await expect(c).resolves.toBeNull();
      expect(LOCATION_WATCH_CONFIG.probeStaleAfterMs).toBe(3 * LOCATION_WATCH_CONFIG.probeTimeoutMs);
    } finally {
      jest.useRealTimers();
    }
  });

  it('an overdue watchdog tick before the "active" event cannot report "lost"', () => {
    const c = GPS_HEALTH_CONFIG;
    const m = new GpsHealthMonitor(c);
    m.start(0, 5);
    // App leaves 'active' at 1 s: unlimited grace.
    m.grantGrace(gpsGraceUntilForAppState('background', 1_000, c.resumeLostGraceMs));
    // Back after 10 minutes: an overdue tick runs before the 'active' event.
    expect(m.evaluate(600_000).status).toBe('ok');
    // 'active' narrows the grace.
    m.grantGrace(gpsGraceUntilForAppState('active', 600_100, c.resumeLostGraceMs));
    expect(m.evaluate(600_100 + c.resumeLostGraceMs - 1).status).toBe('ok');
    expect(m.evaluate(600_100 + c.resumeLostGraceMs).status).toBe('lost');
    expect(gpsGraceUntilForAppState('inactive', 5, 10)).toBe(Infinity);
    const src = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'useNavigation.ts'), 'utf8');
    const grant = src.indexOf('grantGrace(gpsGraceUntilForAppState(next');
    const activeReturn = src.indexOf("if (next !== 'active') return;");
    expect(grant).toBeGreaterThan(0);
    expect(grant).toBeLessThan(activeReturn); // granted for EVERY state change
  });

  it('after a GPS gap the whole route is used, so a parallel opposite leg is not matched', () => {
    // East 300 m, north 30 m, back WEST 300 m (y=30), north 30 m, then EAST (y=60).
    const pts = [east(0), east(300), east(300, 30), east(0, 30), east(0, 60), east(400, 60)];
    const total = buildRouteIndex(pts).cumulative[pts.length - 1];
    const route: NavigationRoute = {
      points: pts, totalDistanceMeters: total, totalDurationSeconds: total / 10,
      steps: [{ instruction: 'Go', maneuverLocation: pts[0], distanceMeters: total, durationSeconds: 0, maneuverType: 'depart', maneuverModifier: null, streetName: null, exit: null }],
    };
    const engine = new NavigationEngine(route, NAVIGATION_CONFIG);
    // Last seen at x=220 on the first leg; after a tunnel the car is on the
    // LAST leg at x=270, y=60, heading east (correct direction).
    const car = east(270, 60);
    const noGapInfo = engine.computeProgress(car, 220, 90, 220, null);
    // Without the gap rule the window offers only the westbound leg 30 m away.
    expect(noGapInfo.headingOpposesRoute).toBe(true);
    const afterGap = engine.computeProgress(car, 220, 90, 220, WRONG_WAY_CONFIG.gpsGapFallbackAfterMs + 1_000);
    expect(afterGap.headingOpposesRoute).toBe(false);
    expect(afterGap.matchedAlongMeters).toBeGreaterThan(900);
    // A normal 1 s cadence keeps using the window.
    const normal = engine.computeProgress(east(225), 220, 90, 220, 1_000);
    expect(normal.matchedAlongMeters).toBeCloseTo(225, -1);
  });

  it('a new route clears the stale wrong-way verdict of the last fix', () => {
    const loc: NavigationLocation = { ...fix(east(10), 8), routeHeading: { opposesRoute: true, wrongWay: true } };
    const cleared = withoutRouteVerdict(loc)!;
    expect(cleared.routeHeading).toBeUndefined();
    expect(cleared.position).toEqual(loc.position);
    expect(withoutRouteVerdict(null)).toBeNull();
    const plain = fix(east(10), 8);
    expect(withoutRouteVerdict(plain)).toBe(plain);
    const src = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'useNavigation.ts'), 'utf8');
    const applyRoute = src.slice(src.indexOf('const applyRoute'), src.indexOf('const finishArrived'));
    expect(applyRoute).toMatch(/setLocation\(withoutRouteVerdict\)/);
  });

  it('a single opposing sample detaches the arrow but may not move the route cut backwards', () => {
    const pts = [east(0), east(250), east(500)];
    const r = resolveCarDisplay({
      routeIndex: buildRouteIndex(pts),
      sample: { ...fix(east(200, 2), 8), bearingDegrees: 270 },
      verdict: { opposesRoute: true, wrongWay: false },
      prevMatch: { progressMeters: 205, segmentIndex: 0 },
      prevMatched: east(205),
      lastStableBearing: 90,
      tracking: CAR_TRACKING_CONFIG,
      wrongWayConfig: WRONG_WAY_CONFIG,
    });
    expect(r.followReal).toBe(true);
    expect(r.wrongWay).toBe(false);
    const src = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'useCarTracking.ts'), 'utf8');
    expect(src).toMatch(/allowBackward:\s*wrongWay,/);
  });

  it('a new route that starts against the driving direction never turns the arrow backwards', () => {
    // Right after a reroute the fix carries no verdict yet (see above).
    const input = {
      routeIndex: buildRouteIndex([east(0), east(250), east(500)]),
      verdict: null,
      prevMatch: null,
      prevMatched: east(105),
      lastStableBearing: 270,
      tracking: CAR_TRACKING_CONFIG,
      wrongWayConfig: WRONG_WAY_CONFIG,
    };
    const against = resolveCarDisplay({ ...input, sample: { ...fix(east(100, 2), 8), bearingDegrees: 270 } });
    expect(against.followReal).toBe(true);
    expect(against.bearing).toBeCloseTo(270, 0);
    expect(against.wrongWay).toBe(false); // not confirmed: the line is not regrown
    // Driving with the new route: snapped as usual.
    const along = resolveCarDisplay({ ...input, sample: { ...fix(east(100, 2), 8), bearingDegrees: 90 } });
    expect(along.followReal).toBe(false);
    expect(along.bearing).toBeCloseTo(90, 0);
  });

  it('first sample after a reroute: the cut starts where the arrow is, not ahead of it', () => {
    const pts = [east(0), east(250), east(500)];
    const idx = buildRouteIndex(pts);
    expect(glideStartProgress(idx, null, east(120, 3), CAR_TRACKING_CONFIG)).toBeCloseTo(120, -1);
    expect(glideStartProgress(idx, { progressMeters: 77, segmentIndex: 0 }, east(120), CAR_TRACKING_CONFIG)).toBe(77);
    expect(glideStartProgress(idx, null, null, CAR_TRACKING_CONFIG)).toBeNull();
  });
});

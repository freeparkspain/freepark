import {
  headingOpposesNearbyRoute,
  headingVerdict,
  nearbyRouteHeadingDelta,
  reliableHeading,
  WrongWayDetector,
} from '../navigation/services/wrongWay';
import { resolveCarDisplay } from '../navigation/services/carDisplay';
import { buildRouteIndex, matchToRoute, PrevMatch } from '../navigation/services/routeMatcher';
import { resolveTravelBearing, shortestBearingDelta } from '../navigation/services/bearing';
import { NavigationEngine } from '../navigation/navigationEngine';
import { RerouteController } from '../navigation/rerouteController';
import { CAR_TRACKING_CONFIG, NAVIGATION_CONFIG, WRONG_WAY_CONFIG } from '../constants/navigation';
import { LocationSample, NavigationRoute } from '../types/navigation';
import { LatLng } from '../types/parking';
import { haversineDistance } from '../utils/geo';

// Straight west→east route (bearing 90°) at latitude 40, ~767 m long.
const M_PER_DEG_LAT = 111_320;
const M_PER_DEG_LON = M_PER_DEG_LAT * Math.cos((40 * Math.PI) / 180);
const east = (meters: number, northMeters = 0): LatLng => ({
  latitude: 40 + northMeters / M_PER_DEG_LAT,
  longitude: meters / M_PER_DEG_LON,
});
const coords: LatLng[] = [east(0), east(250), east(500), east(750)];
const index = buildRouteIndex(coords);

const sample = (position: LatLng, bearing: number | null, speed: number | null, t: number): LocationSample => ({
  position, bearingDegrees: bearing, speedMps: speed, accuracyMeters: 5, timestampMs: t,
});

describe('wrong-way primitives', () => {
  it('trusts the GPS course only when moving fast enough', () => {
    expect(reliableHeading({ bearingDegrees: 270, speedMps: 8 }, WRONG_WAY_CONFIG.minSpeedMps)).toBe(270);
    expect(reliableHeading({ bearingDegrees: 270, speedMps: 1 }, WRONG_WAY_CONFIG.minSpeedMps)).toBeNull();
    expect(reliableHeading({ bearingDegrees: null, speedMps: 8 }, WRONG_WAY_CONFIG.minSpeedMps)).toBeNull();
    expect(reliableHeading({ bearingDegrees: 270, speedMps: null }, WRONG_WAY_CONFIG.minSpeedMps)).toBeNull();
  });

  it('has a dead band between "with" and "against" the route (no flapping mid-turn)', () => {
    expect(headingVerdict(180, WRONG_WAY_CONFIG)).toBe(true);
    expect(headingVerdict(-150, WRONG_WAY_CONFIG)).toBe(true);
    expect(headingVerdict(10, WRONG_WAY_CONFIG)).toBe(false);
    expect(headingVerdict(90, WRONG_WAY_CONFIG)).toBeNull();
  });

  it('compares the heading with the BEST-aligned nearby route part', () => {
    expect(nearbyRouteHeadingDelta(coords, east(300, 3), 270, 40)).toBeCloseTo(180, 0);
    expect(nearbyRouteHeadingDelta(coords, east(300, 3), 95, 40)).toBeCloseTo(5, 0);
    // Far from the route → no opinion.
    expect(nearbyRouteHeadingDelta(coords, east(300, 200), 270, 40)).toBeNull();
  });

  it('does not call an out-and-back route (same street, both ways) wrong-way near the turn', () => {
    const outAndBack = [east(0), east(300), east(300, 6), east(0, 6)];
    const cumulative = buildRouteIndex(outAndBack).cumulative;
    // Near the turnaround both legs are inside the progress window.
    expect(headingOpposesNearbyRoute(outAndBack, east(280, 3), 270, WRONG_WAY_CONFIG, { cumulative, anchorMeters: 300 })).toBe(false);
    expect(headingOpposesNearbyRoute(outAndBack, east(280, 3), 90, WRONG_WAY_CONFIG, { cumulative, anchorMeters: 300 })).toBe(false);
  });

  it('debounces with hysteresis; slow samples neither confirm nor clear', () => {
    const d = new WrongWayDetector({ enterSamples: 2, exitSamples: 2 });
    expect(d.update(true)).toBe(false);
    expect(d.update(null)).toBe(false);
    expect(d.update(true)).toBe(true);
    expect(d.update(false)).toBe(true);   // one agreeing sample is not enough
    expect(d.update(null)).toBe(true);
    expect(d.update(true)).toBe(true);    // streak broken
    expect(d.update(false)).toBe(true);
    expect(d.update(false)).toBe(false);  // two in a row → back on route
    d.update(true);
    d.reset();
    expect(d.isWrongWay).toBe(false);
  });
});

describe('display bearing never faces forward while the car moves backwards', () => {
  const base = {
    segmentBearing: 90,
    prevMatched: null,
    currentMatched: east(100),
    lastStable: 90,
    minReliableSpeedMps: CAR_TRACKING_CONFIG.minReliableSpeedMps,
  };

  it('uses the reliable GPS heading when it opposes the snapped segment', () => {
    expect(resolveTravelBearing({
      ...base, snapped: true, gpsBearing: 270, speedMps: 8,
      oppositeHeadingDegrees: WRONG_WAY_CONFIG.oppositeHeadingDegrees,
    })).toBe(270);
  });

  it('keeps the segment bearing for normal driving and for a slow/noisy reversal', () => {
    const opts = { oppositeHeadingDegrees: WRONG_WAY_CONFIG.oppositeHeadingDegrees };
    expect(resolveTravelBearing({ ...base, ...opts, snapped: true, gpsBearing: 100, speedMps: 8 })).toBe(90);
    expect(resolveTravelBearing({ ...base, ...opts, snapped: true, gpsBearing: 270, speedMps: 0.5 })).toBe(90);
  });
});

describe('heading-aware route matching', () => {
  // Out along y=0, back along y=+6 m (a route that uses the same street twice).
  const outAndBack = [east(0), east(300), east(300, 6), east(0, 6)];
  const obIndex = buildRouteIndex(outAndBack);
  const prev: PrevMatch = { progressMeters: 200, segmentIndex: 0 };
  const car = east(200, 2); // 2 m from the out leg, 4 m from the return leg

  it('without a heading, snaps to the nearest leg', () => {
    expect(matchToRoute(obIndex, car, prev, CAR_TRACKING_CONFIG).routeSegmentIndex).toBe(0);
  });

  it('with a westbound heading, prefers the leg the car really drives on', () => {
    const m = matchToRoute(obIndex, car, prev, CAR_TRACKING_CONFIG, {
      headingDegrees: 270, wrongWay: WRONG_WAY_CONFIG,
    });
    expect(m.routeSegmentIndex).toBe(2);
    expect(Math.abs(shortestBearingDelta(m.bearing, 270))).toBeLessThan(5);
  });

  it('follows the car backwards when allowed (confirmed wrong-way) instead of holding', () => {
    const p: PrevMatch = { progressMeters: 400, segmentIndex: 1 };
    const held = matchToRoute(index, east(300), p, CAR_TRACKING_CONFIG);
    expect(held.routeProgressMeters).toBeCloseTo(400, 0);
    const followed = matchToRoute(index, east(300), p, CAR_TRACKING_CONFIG, { allowBackward: true });
    expect(followed.routeProgressMeters).toBeCloseTo(300, 0);
  });
});

/** A straight-line NavigationRoute over `points` (one depart step). */
function routeOver(points: LatLng[]): NavigationRoute {
  const total = buildRouteIndex(points).cumulative[points.length - 1];
  return {
    points,
    totalDistanceMeters: total,
    totalDurationSeconds: total / 10,
    steps: [
      { instruction: 'Go', maneuverLocation: points[0], distanceMeters: total, durationSeconds: 0, maneuverType: 'depart', maneuverModifier: null, streetName: null, exit: null },
      { instruction: 'Arrive', maneuverLocation: points[points.length - 1], distanceMeters: 0, durationSeconds: 0, maneuverType: 'arrive', maneuverModifier: null, streetName: null, exit: null },
    ],
  };
}

/**
 * Simulates the real pipeline for one route: useNavigation (engine + ONE
 * WrongWayDetector → verdict) feeding useCarTracking (resolveCarDisplay).
 */
function pipeline(points: LatLng[]) {
  const engine = new NavigationEngine(routeOver(points), NAVIGATION_CONFIG);
  const routeIndex = buildRouteIndex(points);
  const detector = new WrongWayDetector(WRONG_WAY_CONFIG);
  let travelled = 0;
  let anchor = 0;
  let prevMatch: PrevMatch | null = null;
  let prevMatched: LatLng | null = null;
  let lastBearing = 90;
  let t = 1_000;
  return {
    detector,
    get prevMatch() { return prevMatch; },
    step(position: LatLng, bearing: number, speed: number) {
      const s = sample(position, bearing, speed, t);
      t += 1_000;
      const progress = engine.computeProgress(
        position, travelled, reliableHeading(s, WRONG_WAY_CONFIG.minSpeedMps), anchor,
      );
      travelled = progress.travelledMeters;
      anchor = progress.matchedAlongMeters;
      const wrongWay = detector.update(progress.headingOpposesRoute);
      const r = resolveCarDisplay({
        routeIndex,
        sample: s,
        verdict: { opposesRoute: progress.headingOpposesRoute, wrongWay },
        prevMatch, prevMatched,
        lastStableBearing: lastBearing,
        tracking: CAR_TRACKING_CONFIG,
        wrongWayConfig: WRONG_WAY_CONFIG,
      });
      prevMatch = { progressMeters: r.match.routeProgressMeters, segmentIndex: r.match.routeSegmentIndex };
      prevMatched = r.target;
      lastBearing = r.bearing;
      return { ...r, progress, wrongWay };
    },
  };
}

describe('U-turn on the route (navigation verdict → resolveCarDisplay)', () => {
  it('follows the real position + heading while driving back, then resumes snapping smoothly', () => {
    const p = pipeline(coords);

    // Drive east along the route (2 m GPS offset) — snapped, facing the route.
    for (let x = 0; x <= 300; x += 10) {
      const r = p.step(east(x, 2), 90, 10);
      expect(r.match.isSnappedToRoute).toBe(true);
      expect(r.bearing).toBeCloseTo(90, 0);
    }

    // U-turn, then drive back west for 150 m.
    let previousLon = east(300, 2).longitude;
    let rerouteWanted = false;
    for (let x = 292; x >= 150; x -= 8) {
      const raw = east(x, 2);
      const r = p.step(raw, 270, 8);
      // Arrow is at the REAL position and faces the REAL direction from the
      // very first opposing sample — never "facing forward, sliding back".
      expect(r.target).toEqual(raw);
      expect(r.match.isSnappedToRoute).toBe(false);
      expect(Math.abs(shortestBearingDelta(r.bearing, 270))).toBeLessThan(1);
      expect(r.target.longitude).toBeLessThan(previousLon);
      previousLon = r.target.longitude;
      // The same decision is what reroutes: arrow detached ⇒ wrong-way state.
      if (r.wrongWay) rerouteWanted = true;
    }
    expect(rerouteWanted).toBe(true);
    expect(p.detector.isWrongWay).toBe(true);
    // Progress followed the car back (not held at ~300 m).
    expect(p.prevMatch!.progressMeters).toBeLessThan(170);

    // Second U-turn: east again. Snapping resumes at the car's real place.
    const resumed = [p.step(east(152, 2), 90, 8), p.step(east(160, 2), 90, 8), p.step(east(168, 2), 90, 8)];
    const last = resumed[resumed.length - 1];
    expect(p.detector.isWrongWay).toBe(false);
    expect(last.match.isSnappedToRoute).toBe(true);
    expect(last.match.routeProgressMeters).toBeCloseTo(168, -1);
    // No jump: the snapped arrow is within GPS offset of the real car…
    expect(haversineDistance(last.target, east(168, 2))).toBeLessThan(3);
    // …and no spin: the arrow faces the route direction.
    expect(last.bearing).toBeCloseTo(90, 0);
  });

  const displayAt = (speed: number) => resolveCarDisplay({
    routeIndex: index,
    sample: sample(east(100, 2), 270, speed, 1_000),
    // Below the reliable-heading speed the navigation verdict has no opinion.
    verdict: { opposesRoute: null, wrongWay: false },
    prevMatch: { progressMeters: 102, segmentIndex: 0 },
    prevMatched: east(102),
    lastStableBearing: 90,
    tracking: CAR_TRACKING_CONFIG,
    wrongWayConfig: WRONG_WAY_CONFIG,
  });

  it('does not react to a slow reversal (parking manoeuvre / GPS noise)', () => {
    const r = displayAt(0.8);
    expect(r.match.isSnappedToRoute).toBe(true);
    expect(r.bearing).toBeCloseTo(90, 0);
    expect(r.followReal).toBe(false);
  });

  it('does not flip 180° while creeping at 5–9 km/h with one opposing GPS course', () => {
    // 2.0 m/s: above the "moving" speed for bearings (1.5) but below the
    // reliable-heading speed (2.5) — the noisy band.
    expect(2.0).toBeGreaterThan(CAR_TRACKING_CONFIG.minReliableSpeedMps);
    expect(2.0).toBeLessThan(WRONG_WAY_CONFIG.minSpeedMps);
    const r = displayAt(2.0);
    expect(r.match.isSnappedToRoute).toBe(true);
    expect(r.bearing).toBeCloseTo(90, 0);
  });
});

describe('wrong-way is judged near the car\'s PROGRESS only', () => {
  it('a parallel one-way street 30 m away does not mask driving against the route', () => {
    // One-way pair: east on y=0 for 500 m, north 30 m, west on y=30 back.
    const loop = [east(0), east(250), east(500), east(500, 30), east(250, 30), east(0, 30)];
    const p = pipeline(loop);
    for (let x = 0; x <= 200; x += 10) p.step(east(x, 1), 90, 10);
    // U-turn on y=0: heading west — aligned with the westbound twin street
    // 30 m away (within the 40 m radius) but far away ALONG the route.
    const a = p.step(east(195, 1), 270, 8);
    const b = p.step(east(187, 1), 270, 8);
    expect(a.progress.headingOpposesRoute).toBe(true);
    expect(b.wrongWay).toBe(true);
    expect(b.followReal).toBe(true);
    // Without the progress window the twin street would hide it:
    expect(headingOpposesNearbyRoute(loop, east(187, 1), 270, WRONG_WAY_CONFIG)).toBe(false);
  });

  it('a U-turn on the second pass of an already driven street is detected', () => {
    // Out east 400 m and back west on the SAME line (U-turn at a roundabout).
    const outAndBack = [east(0), east(200), east(400), east(200), east(0)];
    const p = pipeline(outAndBack);
    for (let x = 0; x <= 400; x += 10) p.step(east(x), 90, 10);
    for (let x = 390; x >= 150; x -= 10) {
      const r = p.step(east(x), 270, 10);
      expect(r.wrongWay).toBe(false); // correct direction on the way back
      expect(r.match.isSnappedToRoute).toBe(true);
    }
    // Now turn around on the way back: heading east = the OUT leg's direction.
    const a = p.step(east(158), 90, 8);
    const b = p.step(east(166), 90, 8);
    expect(a.progress.headingOpposesRoute).toBe(true);
    expect(b.wrongWay).toBe(true);
    expect(b.followReal).toBe(true);
  });
});

describe('engine + reroute on wrong-way driving', () => {
  const total = index.cumulative[index.cumulative.length - 1];
  const route: NavigationRoute = {
    points: coords,
    totalDistanceMeters: total,
    totalDurationSeconds: total / 10,
    steps: [
      { instruction: 'Head east', maneuverLocation: coords[0], distanceMeters: total, durationSeconds: 0, maneuverType: 'depart', maneuverModifier: null, streetName: 'A', exit: null },
      { instruction: 'Arrive', maneuverLocation: coords[3], distanceMeters: 0, durationSeconds: 0, maneuverType: 'arrive', maneuverModifier: null, streetName: null, exit: null },
    ],
  };
  const engine = new NavigationEngine(route, NAVIGATION_CONFIG);

  it('a car driving back ON the route line is not off-route by distance, but opposes the route', () => {
    const p = engine.computeProgress(east(200, 2), 300, 270);
    expect(p.isOffRoute).toBe(false);
    expect(p.headingOpposesRoute).toBe(true);
    expect(engine.computeProgress(east(200, 2), 0, 90).headingOpposesRoute).toBe(false);
    expect(engine.computeProgress(east(200, 2), 0, null).headingOpposesRoute).toBeNull();
    expect(engine.computeProgress(east(200, 2), 0, 0).headingOpposesRoute).toBeNull();
  });

  it('reroutes on the first confirmed wrong-way sample (cooldown still applies)', () => {
    const c = new RerouteController({ ...NAVIGATION_CONFIG, offRouteConfirmationsRequired: 3 });
    expect(c.update(true, 1_000, true)).toBe(true);
    c.markRerouted(1_000);
    expect(c.update(true, 2_000, true)).toBe(false);
    expect(c.update(true, 1_000 + NAVIGATION_CONFIG.rerouteCooldownMillis, true)).toBe(true);
  });

  it('the full wrong-way chain triggers a reroute within ~2 GPS samples', () => {
    const detector = new WrongWayDetector(WRONG_WAY_CONFIG);
    const reroute = new RerouteController(NAVIGATION_CONFIG);
    let travelled = 300;
    let rerouteAt: number | null = null;
    for (let i = 0; i < 5 && rerouteAt === null; i++) {
      const p = engine.computeProgress(east(290 - i * 8, 2), travelled, 270);
      travelled = p.travelledMeters;
      const wrongWay = detector.update(p.headingOpposesRoute);
      if (reroute.update(p.isOffRoute || wrongWay, 1_000 * (i + 1), wrongWay)) rerouteAt = i + 1;
    }
    expect(rerouteAt).toBe(WRONG_WAY_CONFIG.enterSamples);
  });
});

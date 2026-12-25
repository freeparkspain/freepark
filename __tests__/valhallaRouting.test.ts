import { setLanguage } from '../i18n';
import fixture from './fixtures/valhalla-route-malaga.json';
import { mapValhallaManeuverType, mapValhallaToRoute } from '../services/navigation/valhallaMapper';
import { buildValhallaRouteRequest } from '../services/navigation/valhallaApiService';
import {
  createDefaultNavigationRepository,
  UnconfiguredNavigationRepository,
  ValhallaNavigationRepository,
} from '../services/navigation/navigationRepository';
import { NavigationEngine } from '../navigation/navigationEngine';
import { NAVIGATION_CONFIG } from '../constants/navigation';
import { NavigationError } from '../types/navigation';
import { ValhallaRouteResponse } from '../services/navigation/valhallaTypes';

// Fixture: a real response from a Valhalla server (FOSSGIS public instance,
// 2026-10-12) for a short drive in central Málaga — OSM-derived data (ODbL).
const response = fixture as unknown as ValhallaRouteResponse;

describe('Valhalla route mapping (real response)', () => {
  const route = mapValhallaToRoute(response);

  it('decodes the road geometry (not a straight line)', () => {
    expect(route.points.length).toBeGreaterThan(50);
    expect(route.points[0].latitude).toBeCloseTo(36.7196, 3);
    expect(route.points[0].longitude).toBeCloseTo(-4.4200, 3);
  });

  it('converts distance (km → m) and duration', () => {
    expect(route.totalDistanceMeters).toBeCloseTo(1_934, 0);
    expect(route.totalDurationSeconds).toBeCloseTo(502.3, 0);
  });

  it('maps every maneuver with its location, street and instruction', () => {
    expect(route.steps).toHaveLength(10);
    expect(route.steps[0]).toMatchObject({ maneuverType: 'depart', streetName: 'Calle Molina Lario', instruction: 'Drive south on Calle Molina Lario' });
    expect(route.steps[1]).toMatchObject({ maneuverType: 'turn', maneuverModifier: 'right', streetName: 'Plaza de la Marina' });
    expect(route.steps[1].distanceMeters).toBeCloseTo(263, 0);
    expect(route.steps[5]).toMatchObject({ maneuverModifier: 'slight right' });
    expect(route.steps[9]).toMatchObject({ maneuverType: 'arrive', maneuverModifier: 'right' });
    // Each maneuver point lies on the decoded route.
    for (const step of route.steps) expect(route.points).toContainEqual(step.maneuverLocation);
  });

  it('drives the existing navigation engine', () => {
    const engine = new NavigationEngine(route, NAVIGATION_CONFIG);
    const atStart = engine.computeProgress(route.points[0]);
    expect(atStart.upcomingStep?.maneuverModifier).toBe('right');
    expect(atStart.remainingDistanceMeters).toBeGreaterThan(1_800);
    const atEnd = engine.computeProgress(route.points[route.points.length - 1]);
    expect(atEnd.hasArrived).toBe(true);
  });
});

describe('Valhalla errors and request', () => {
  it('no path → non-recoverable "No route found"', () => {
    expect(() => mapValhallaToRoute({ error_code: 442, error: 'No path could be found for input', status_code: 400 }))
      .toThrow(new NavigationError('No route found to this place', false));
  });

  it('rejects ferries and invalid trips', () => {
    const ferry = { trip: { ...response.trip!, summary: { ...response.trip!.summary, has_ferry: true } } };
    expect(() => mapValhallaToRoute(ferry)).toThrow(/ferry/);
    expect(() => mapValhallaToRoute({ trip: { ...response.trip!, status: 1 } })).toThrow(/No route/);
  });

  it('maps maneuver codes to the app vocabulary', () => {
    expect(mapValhallaManeuverType(15)).toEqual({ type: 'turn', modifier: 'left' });
    expect(mapValhallaManeuverType(26)).toEqual({ type: 'roundabout', modifier: null });
    expect(mapValhallaManeuverType(99)).toEqual({ type: 'continue', modifier: null });
  });

  it('asks for the instructions in the language of the app', () => {
    const request = () => JSON.parse(buildValhallaRouteRequest(
      { latitude: 36.72, longitude: -4.42 },
      { latitude: 36.73, longitude: -4.41 },
    ));
    const body = request();
    expect(body).toMatchObject({
      costing: 'auto',
      units: 'kilometers',
      locations: [{ lat: 36.72, lon: -4.42, type: 'break' }, { lat: 36.73, lon: -4.41, type: 'break' }],
      directions_options: { language: 'en-US' },
    });
    setLanguage('de');
    try {
      expect(request()).toMatchObject({ language: 'de-DE', directions_options: { language: 'de-DE' } });
    } finally {
      setLanguage('en');
    }
  });
});

describe('routing provider wiring', () => {
  it('uses Valhalla when configured', () => {
    expect(createDefaultNavigationRepository('valhalla', { baseUrl: 'x', requestTimeoutMs: 1 }, {
      baseUrl: 'http://valhalla:8002', requestTimeoutMs: 1_000,
    })).toBeInstanceOf(ValhallaNavigationRepository);
  });

  it('fails clearly — never silently switches service — when Valhalla has no URL', async () => {
    const repository = createDefaultNavigationRepository('valhalla', { baseUrl: 'x', requestTimeoutMs: 1 }, null);
    expect(repository).toBeInstanceOf(UnconfiguredNavigationRepository);
    await expect(repository.getRoute({ latitude: 0, longitude: 0 }, { latitude: 1, longitude: 1 }))
      .rejects.toThrow(/EXPO_PUBLIC_VALHALLA_URL/);
  });
});

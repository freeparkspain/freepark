import { buildValhallaRouteRequest, ValhallaApiService } from '../services/navigation/valhallaApiService';
import {
  ValhallaNavigationRepository,
  withHeadingFallback,
} from '../services/navigation/navigationRepository';
import { ValhallaRouteResponse } from '../services/navigation/valhallaTypes';
import { NavigationError, NavigationRoute, RouteRequestOptions } from '../types/navigation';
import { ROUTING_HEADING_CONFIG } from '../constants/navigation';

const cfg = { baseUrl: 'http://valhalla:8002', requestTimeoutMs: 1_000, language: 'en-US' };
const a = { latitude: 36.72, longitude: -4.42 };
const b = { latitude: 36.73, longitude: -4.41 };

const fakeRoute: NavigationRoute = {
  points: [a, b], steps: [], totalDistanceMeters: 1, totalDurationSeconds: 1,
};

describe('Valhalla request — origin heading', () => {
  it('sets heading + tolerance on the origin only', () => {
    const body = JSON.parse(buildValhallaRouteRequest(cfg, a, b, { originHeadingDegrees: 365.4 }));
    expect(body.locations[0]).toMatchObject({
      heading: 5,
      heading_tolerance: ROUTING_HEADING_CONFIG.valhallaHeadingToleranceDegrees,
    });
    expect(body.locations[1].heading).toBeUndefined();
  });

  it('omits heading when unknown', () => {
    const body = JSON.parse(buildValhallaRouteRequest(cfg, a, b, { originHeadingDegrees: null }));
    expect(body.locations[0].heading).toBeUndefined();
    expect(body.locations[0].heading_tolerance).toBeUndefined();
  });
});

describe('withHeadingFallback', () => {
  const heading: RouteRequestOptions = { originHeadingDegrees: 90 };

  it('retries once WITHOUT the heading when the engine rejects the request', async () => {
    const seen: (number | null | undefined)[] = [];
    const route = await withHeadingFallback(heading, async (opts) => {
      seen.push(opts?.originHeadingDegrees);
      if (opts?.originHeadingDegrees != null) throw new NavigationError('No route found', false);
      return fakeRoute;
    });
    expect(route).toBe(fakeRoute);
    expect(seen).toEqual([90, null]);
  });

  it('does not retry network/timeouts, cancellation, or requests without a heading', async () => {
    let calls = 0;
    const network = () => withHeadingFallback(heading, async () => {
      calls++;
      throw new NavigationError('No connection to the routing server', true);
    });
    await expect(network()).rejects.toThrow(/No connection/);
    expect(calls).toBe(1);

    calls = 0;
    const aborted = () => withHeadingFallback(heading, async () => {
      calls++;
      throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    });
    await expect(aborted()).rejects.toThrow(/Aborted/);
    expect(calls).toBe(1);

    calls = 0;
    const plain = () => withHeadingFallback(undefined, async () => {
      calls++;
      throw new NavigationError('No route found', false);
    });
    await expect(plain()).rejects.toThrow(/No route/);
    expect(calls).toBe(1);
  });

  it('is wired into the Valhalla repository (heading passed to the API)', async () => {
    const seen: (RouteRequestOptions | undefined)[] = [];
    const api: ValhallaApiService = {
      async fetchRoute(_o, _d, _s, options): Promise<ValhallaRouteResponse> {
        seen.push(options);
        return { error_code: 442, error: 'No path could be found for input' } as ValhallaRouteResponse;
      },
      async status() { return true; },
    };
    const repo = new ValhallaNavigationRepository(api);
    await expect(repo.getRoute(a, b, undefined, heading)).rejects.toThrow();
    expect(seen.map((o) => o?.originHeadingDegrees)).toEqual([90, null]);
  });
});

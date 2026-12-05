import {
  BackendCandidateSource,
  FallbackCandidateSource,
  LocalCandidateSource,
  CandidateQuery,
  downsampleRoute,
  remainingRoute,
} from '../services/parking/tripCandidates';
import { FreeParkApi, ApiError } from '../services/api/freeparkApi';
import { TRIP_PARKING_CONFIG } from '../constants/tripParking';
import { OsmParking, LatLng } from '../types/parking';
import { distanceMeters } from '../shared/geo';

const START: LatLng = { latitude: 36.70, longitude: -4.42 };
const north = (m: number, east = 0): LatLng => ({
  latitude: START.latitude + m / 111_320,
  longitude: START.longitude + east / (111_320 * Math.cos((START.latitude * Math.PI) / 180)),
});
const ROUTE = [START, north(1_000), north(2_000)];
const DESTINATION = ROUTE[2];
const NOW = Date.parse('2026-10-12T10:00:00Z'); // Monday 12:00 local

function osm(id: string, position: LatLng, tags: Record<string, string>): OsmParking {
  return { id, position, polygon: null, polyline: null, tags, dataSource: 'osm', fetchedAt: NOW - 60_000 };
}

const query = (overrides: Partial<CandidateQuery> = {}): CandidateQuery => ({
  remainingRoute: ROUTE,
  remainingDurationSeconds: 200,
  destination: DESTINATION,
  departureMs: Date.now(),
  filter: { filter: 'free', includeUnverifiedFree: true },
  minStayMinutes: 60,
  config: TRIP_PARKING_CONFIG,
  ...overrides,
});

describe('route helpers', () => {
  it('cuts the route at the travelled distance', () => {
    const rest = remainingRoute(ROUTE, 500);
    expect(distanceMeters(rest[0], north(500))).toBeLessThan(1);
    expect(rest[rest.length - 1]).toEqual(DESTINATION);
    expect(rest).toHaveLength(3);
  });

  it('downsamples long routes but keeps both ends', () => {
    const long = Array.from({ length: 1_000 }, (_, i) => north(i * 2));
    const sampled = downsampleRoute(long, 100);
    expect(sampled).toHaveLength(100);
    expect(sampled[0]).toEqual(long[0]);
    expect(sampled[99]).toEqual(long[999]);
  });
});

describe('LocalCandidateSource', () => {
  const parkings = [
    osm('w1', north(1_900, 60), { fee: 'no', name: 'Free near destination' }),
    osm('w2', north(1_950, 40), { name: 'Unknown fee' }),
    osm('w3', north(1_980, 30), { fee: 'yes' }),
    osm('w4', north(500, 3_000), { fee: 'no', name: 'Far away' }),
    osm('w5', north(1_990, 20), { fee: 'no', access: 'private' }),
  ];

  it('returns only parkings that pass the shared free filter and the walk limit', async () => {
    const source = new LocalCandidateSource(() => parkings);
    const result = await source.find(query());
    expect(result.origin).toBe('local');
    expect(result.candidates.map((c) => c.id)).toEqual(['w1']);
    expect(result.candidates[0]).toMatchObject({ status: 'likely_free', verdict: 'free', verified: false });
    expect(result.parkings.get('w1')).toBeDefined();
  });

  it('strict mode (verified only) finds nothing from unverified OSM data', async () => {
    const source = new LocalCandidateSource(() => parkings);
    const result = await source.find(query({ filter: { filter: 'free', includeUnverifiedFree: false } }));
    expect(result.candidates).toEqual([]);
  });

  it('fetches the destination area at most once per destination', async () => {
    let fetches = 0;
    const source = new LocalCandidateSource(() => [], async () => {
      fetches += 1;
      return [osm('w9', north(1_990, 50), { fee: 'no' })];
    });
    await source.find(query());
    await source.find(query());
    await source.find(query());
    expect(fetches).toBe(1);
    expect((await source.find(query())).candidates.map((c) => c.id)).toEqual(['w9']);
    await source.find(query({ destination: north(1_000) }));
    expect(fetches).toBe(2);
  });

  it('an area fetch failure degrades to cached parkings', async () => {
    const source = new LocalCandidateSource(() => [parkings[0]], async () => { throw new Error('overpass down'); });
    expect((await source.find(query())).candidates.map((c) => c.id)).toEqual(['w1']);
  });
});

describe('BackendCandidateSource / fallback', () => {
  it('falls back to local data with a visible notice when the API fails or times out', async () => {
    const api = new FreeParkApi({
      baseUrl: 'http://api.test',
      timeoutMs: 20,
      fetchImpl: ((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      })) as typeof fetch,
    });
    const source = new FallbackCandidateSource(
      new BackendCandidateSource(api),
      new LocalCandidateSource(() => [osm('w1', north(1_900, 60), { fee: 'no' })]),
    );
    const result = await source.find(query());
    expect(result.origin).toBe('local');
    expect(result.notice).toMatch(/timed out/);
    expect(result.candidates.map((c) => c.id)).toEqual(['w1']);
  });

  it('a malformed server response is an error, not an empty list', async () => {
    const api = new FreeParkApi({
      baseUrl: 'http://api.test',
      fetchImpl: (async () => new Response(JSON.stringify({ items: 'nope' }), { status: 200 })) as typeof fetch,
    });
    await expect(new BackendCandidateSource(api).find(query())).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('HTTP errors carry status and code', async () => {
    const api = new FreeParkApi({
      baseUrl: 'http://api.test',
      fetchImpl: (async () => new Response(JSON.stringify({ error: 'bad_request', message: 'route is too long' }), { status: 400 })) as typeof fetch,
    });
    const error = await new BackendCandidateSource(api).find(query()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'http', status: 400, code: 'bad_request', message: 'route is too long' });
  });

  it('cancellation propagates as AbortError (no fallback)', async () => {
    const controller = new AbortController();
    controller.abort();
    const api = new FreeParkApi({ baseUrl: 'http://api.test', fetchImpl: (async () => { throw new Error('x'); }) as typeof fetch });
    const source = new FallbackCandidateSource(new BackendCandidateSource(api), new LocalCandidateSource(() => []));
    await expect(source.find(query(), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('an unconfigured API reports not_configured', async () => {
    const api = new FreeParkApi({ baseUrl: null });
    await expect(api.nearby(START, 500, {})).rejects.toMatchObject({ kind: 'not_configured' });
  });
});

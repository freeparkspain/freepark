// Reproduces the 2026-10-12 device logs: Expo's native fetch (SDK 57) rejects a
// cancelled request with "FetchRequestCanceledException" (name "Error"), not
// an AbortError. Race losers must not be blacklisted because of that.

type Behaviour = 'ok' | 'slow-ok' | 'unreachable' | 'hang' | 'http504' | 'out-of-memory';

interface Call { host: string; aborted: () => boolean }

function installFetch(behaviours: Record<string, Behaviour>) {
  const calls: Call[] = [];
  const fetchMock = jest.fn((url: string, init?: { signal?: AbortSignal }) => {
    const host = String(url).split('/')[2];
    const signal = init?.signal;
    calls.push({ host, aborted: () => Boolean(signal?.aborted) });
    const behaviour = behaviours[host] ?? 'hang';
    return new Promise((resolve, reject) => {
      // Expo-style cancellation error — NOT named AbortError.
      signal?.addEventListener('abort', () => reject(new Error(
        'fetch failed: FetchRequestCanceledException: Fetch request has been canceled',
      )));
      const body = { elements: [{ type: 'node', id: 1, lat: 36.72, lon: -4.42, tags: { amenity: 'parking', fee: 'no' } }] };
      const ok = () => resolve({ ok: true, status: 200, json: async () => body });
      if (behaviour === 'ok') setTimeout(ok, 5);
      if (behaviour === 'out-of-memory') {
        const remark = 'runtime error: Query ran out of memory in "query" at line 2. It would need at least 32 MB of RAM to continue.';
        setTimeout(() => resolve({ ok: true, status: 200, json: async () => ({ elements: [], remark }) }), 1);
      }
      if (behaviour === 'slow-ok') setTimeout(ok, 400);
      if (behaviour === 'unreachable') setTimeout(() => reject(new Error('fetch failed: UnexpectedException: Could not connect to the server.')), 1);
      if (behaviour === 'http504') setTimeout(() => resolve({ ok: false, status: 504, json: async () => ({}) }), 1);
    });
  });
  (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;
  return { calls, fetchMock };
}

type OverpassModule = typeof import('../services/overpassService');

function freshModule(): OverpassModule {
  let mod: OverpassModule | null = null;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require('../services/overpassService') as OverpassModule;
  });
  return mod!;
}

const BBOX = [36.7218, -4.4232, 36.7262, -4.4173] as const;

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('Overpass mirror race', () => {
  it('races at most 3 mirrors and does not blacklist cancelled losers', async () => {
    const { calls } = installFetch({
      'maps.mail.ru': 'slow-ok',
      'overpass.kumi.systems': 'ok',
      'overpass-api.de': 'slow-ok',
      'overpass.openstreetmap.ru': 'slow-ok',
      'lz4.overpass-api.de': 'slow-ok',
    });
    const overpass = freshModule();

    const first = await overpass.fetchParkingData(...BBOX);
    expect(first).toHaveLength(1);
    const firstRace = calls.splice(0);
    expect(firstRace).toHaveLength(3);
    // The two losers were cancelled by us (the winner's finished request is
    // aborted too, which is harmless)…
    const losers = firstRace.filter((c) => c.host !== 'overpass.kumi.systems');
    expect(losers.map((c) => c.host).sort()).toEqual(['maps.mail.ru', 'overpass-api.de']);
    expect(losers.every((c) => c.aborted())).toBe(true);
    expect(console.warn).not.toHaveBeenCalled();

    // …and are NOT blacklisted: the next search can still use them (fastest first).
    await overpass.fetchParkingData(...BBOX);
    const secondRace = calls.splice(0).map((c) => c.host);
    expect(secondRace[0]).toBe('overpass.kumi.systems');
    expect(secondRace).toEqual(expect.arrayContaining(['maps.mail.ru', 'overpass-api.de']));
  });

  it('many searches in a row never exhaust the mirror list through cancellations', async () => {
    installFetch({
      'maps.mail.ru': 'ok',
      'overpass.kumi.systems': 'slow-ok',
      'overpass-api.de': 'slow-ok',
      'overpass.openstreetmap.ru': 'slow-ok',
      'lz4.overpass-api.de': 'slow-ok',
    });
    const overpass = freshModule();
    for (let i = 0; i < 10; i += 1) {
      await expect(overpass.fetchParkingData(...BBOX)).resolves.toHaveLength(1);
    }
    const warnings = (console.warn as jest.Mock).mock.calls.map((args) => String(args[0]));
    expect(warnings.some((w) => w.includes('blacklisted'))).toBe(false);
  });

  it('an "out of memory" answer (HTTP 200, no elements) is never read as "no parking here"', async () => {
    const { calls } = installFetch({
      'maps.mail.ru': 'out-of-memory',
      'overpass.kumi.systems': 'ok',
      'overpass-api.de': 'slow-ok',
      'overpass.openstreetmap.ru': 'ok',
      'lz4.overpass-api.de': 'ok',
    });
    const overpass = freshModule();
    // The broken answer arrives FIRST; the search still returns the parking.
    await expect(overpass.fetchParkingData(...BBOX)).resolves.toHaveLength(1);
    // The query was too heavy, the mirror is healthy: it is not blacklisted.
    calls.splice(0);
    await overpass.fetchParkingData(...BBOX);
    expect(calls.map((c) => c.host)).toContain('maps.mail.ru');
  });

  it('when every mirror runs out of memory the search FAILS instead of finding nothing', async () => {
    installFetch({
      'maps.mail.ru': 'out-of-memory', 'overpass.kumi.systems': 'out-of-memory', 'overpass-api.de': 'out-of-memory',
      'overpass.openstreetmap.ru': 'out-of-memory', 'lz4.overpass-api.de': 'out-of-memory',
    });
    const overpass = freshModule();
    await expect(overpass.fetchParkingData(...BBOX)).rejects.toBeInstanceOf(overpass.OverpassUnavailableError);
  });

  it('skips unreachable hosts on the next search', async () => {
    const { calls } = installFetch({
      'maps.mail.ru': 'slow-ok',
      'overpass.kumi.systems': 'unreachable',
      'overpass-api.de': 'unreachable',
      'overpass.openstreetmap.ru': 'ok',
      'lz4.overpass-api.de': 'ok',
    });
    const overpass = freshModule();
    await expect(overpass.fetchParkingData(...BBOX)).resolves.toHaveLength(1);
    calls.splice(0);
    await overpass.fetchParkingData(...BBOX);
    const hosts = calls.map((c) => c.host);
    expect(hosts).not.toContain('overpass.kumi.systems');
    expect(hosts).not.toContain('overpass-api.de');
  });

  it('when nothing answers: a clear, user-facing error and a cooldown (no hammering)', async () => {
    const { fetchMock } = installFetch({
      'maps.mail.ru': 'http504',
      'overpass.kumi.systems': 'unreachable',
      'overpass-api.de': 'unreachable',
      'overpass.openstreetmap.ru': 'unreachable',
      'lz4.overpass-api.de': 'unreachable',
    });
    const overpass = freshModule();
    const error = await overpass.fetchParkingData(...BBOX).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(overpass.OverpassUnavailableError);
    expect((error as Error).message).toMatch(/not responding/);
    const callsAfterFirst = fetchMock.mock.calls.length;
    const again = await overpass.fetchParkingData(...BBOX).catch((e: unknown) => e);
    expect((again as Error).message).toMatch(/try again in \d+ s/);
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst); // cooldown: no new requests
  });

  it('a caller cancellation surfaces as AbortError and blacklists nothing', async () => {
    const { calls } = installFetch({
      'maps.mail.ru': 'hang', 'overpass.kumi.systems': 'hang', 'overpass-api.de': 'hang',
      'overpass.openstreetmap.ru': 'ok', 'lz4.overpass-api.de': 'ok',
    });
    const overpass = freshModule();
    const controller = new AbortController();
    const pending = overpass.fetchParkingData(...BBOX, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    calls.splice(0);
    // The same three mirrors are still eligible.
    installFetch({ 'maps.mail.ru': 'ok', 'overpass.kumi.systems': 'slow-ok', 'overpass-api.de': 'slow-ok' });
    await expect(overpass.fetchParkingData(...BBOX)).resolves.toHaveLength(1);
  });
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GeoJsonSourceAdapter } from '../src/sources/geojsonAdapter';
import { HttpError, fetchTextWithRetry, silentLogger } from '../src/sources/http';
import { MALAGA_RESIDENTS_SOURCE, MALAGA_ROTATION_SOURCE, residentSpaces, rotationSpaces } from '../src/sources/malaga';
import { OverpassAdapter, attachEntrances, buildCityTiles, buildTileQuery } from '../src/sources/overpassAdapter';
import { parseMatrixTimes } from '../src/routing/valhallaClient';
import { loadExtraSources } from '../src/sources/registry';
import { parseOsmElement } from '../../shared/osm/elements';
import { MALAGA, NOW, offset, osmRecord, CENTER } from './helpers/records';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');
const noSleep = async () => undefined;
const context = { logger: silentLogger, nowMs: NOW };

function scripted(responses: (Response | Error)[]): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    calls.push(String(input));
    const next = responses.shift();
    if (!next) throw new Error('no more scripted responses');
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe('fetchTextWithRetry', () => {
  it('retries 429 honouring Retry-After, then succeeds', async () => {
    const delays: number[] = [];
    const { fetchImpl, calls } = scripted([
      new Response('busy', { status: 429, headers: { 'retry-after': '7' } }),
      new Response('ok', { status: 200 }),
    ]);
    const text = await fetchTextWithRetry('https://api.test/x', { fetchImpl, sleep: async (ms) => { delays.push(ms); }, baseDelayMs: 100 });
    expect(text).toBe('ok');
    expect(calls).toHaveLength(2);
    expect(delays[0]).toBeGreaterThanOrEqual(7_000);
  });

  it('retries 5xx with bounded attempts', async () => {
    const { fetchImpl, calls } = scripted([
      new Response('', { status: 502 }), new Response('', { status: 503 }), new Response('', { status: 504 }),
    ]);
    await expect(fetchTextWithRetry('https://api.test/x', { fetchImpl, sleep: noSleep, maxAttempts: 3 }))
      .rejects.toMatchObject({ name: 'HttpError', status: 504, retryable: true });
    expect(calls).toHaveLength(3);
  });

  it('does not retry a 404', async () => {
    const { fetchImpl, calls } = scripted([new Response('', { status: 404 })]);
    await expect(fetchTextWithRetry('https://api.test/x', { fetchImpl, sleep: noSleep })).rejects.toMatchObject({ status: 404, retryable: false });
    expect(calls).toHaveLength(1);
  });

  it('turns a hanging request into a timeout error', async () => {
    const fetchImpl = ((_: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })) as typeof fetch;
    await expect(fetchTextWithRetry('https://api.test/x', { fetchImpl, sleep: noSleep, timeoutMs: 20, maxAttempts: 2 }))
      .rejects.toThrow(/Timeout after 20 ms/);
  });

  it('enforces the response size limit', async () => {
    const { fetchImpl } = scripted([new Response('x'.repeat(2_000), { status: 200 })]);
    await expect(fetchTextWithRetry('https://api.test/x', { fetchImpl, sleep: noSleep, maxBytes: 1_000 }))
      .rejects.toBeInstanceOf(HttpError);
  });

  it('propagates caller cancellation as AbortError', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(fetchTextWithRetry('https://api.test/x', { signal: controller.signal, fetchImpl: scripted([]).fetchImpl }))
      .rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('Málaga open data adapters (real dataset snapshots, 2026-10-12)', () => {
  it('parses every rotation car park as paid with its capacity', async () => {
    const { fetchImpl } = scripted([
      new Response(fixture('malaga-rotacion.geojson'), { status: 200 }),
      new Response(JSON.stringify({ success: true, result: { metadata_modified: '2025-09-17T02:32:22.296050' } }), { status: 200 }),
    ]);
    const result = await new GeoJsonSourceAdapter(MALAGA_ROTATION_SOURCE, fetchImpl).fetchCity(MALAGA, context);
    expect(result.records).toHaveLength(12);
    expect(result.rejected).toEqual([]);
    expect(result.datasetModifiedAt).toBe('2025-09-17T02:32:22.296Z');
    expect(new Set(result.records.map((r) => r.claim.claim))).toEqual(new Set(['paid']));
    const marina = result.records.find((r) => r.externalId === '6')!;
    expect(marina).toMatchObject({ name: 'Aparcamiento Plaza de la Marina', kind: 'garage', observedAt: '2025-09-17T02:32:22.296Z' });
    expect(marina.claim.capacity).toBe(450);
    expect(marina.claim.priceText).toBeNull(); // the dataset has no tariffs — none invented
  });

  it('residents-only car parks are permit-restricted with an unknown fee', async () => {
    const { fetchImpl } = scripted([
      new Response(fixture('malaga-residentes.geojson'), { status: 200 }),
      new Response('{}', { status: 500 }), new Response('{}', { status: 500 }),
    ]);
    const result = await new GeoJsonSourceAdapter(MALAGA_RESIDENTS_SOURCE, fetchImpl).fetchCity(MALAGA, context);
    expect(result.datasetModifiedAt).toBeNull(); // metadata failure is not fatal
    const huelin = result.records.find((r) => r.externalId === '4165')!;
    expect(huelin.claim).toMatchObject({ claim: 'unknown', access: 'residents', capacity: 218 });
    const cervantes = result.records.find((r) => r.externalId === '1867')!;
    expect(cervantes.claim).toMatchObject({ claim: 'paid', access: 'public', capacity: 436 });
  });

  it('rejects placeholder coordinates such as [0, 0]', async () => {
    const { fetchImpl } = scripted([new Response(fixture('malaga-publicos-municipales.geojson'), { status: 200 })]);
    const adapter = new GeoJsonSourceAdapter({
      ...MALAGA_ROTATION_SOURCE,
      metadataUrl: null,
      interpret: (properties) => ({
        externalId: String(properties.poiid), name: String(properties.name), address: null, kind: 'garage',
        claim: 'unknown', access: 'unknown', capacity: null, evidence: ['test'],
      }),
    }, fetchImpl);
    const result = await adapter.fetchCity(MALAGA, context);
    expect(result.records).toHaveLength(10);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toMatch(/outside Málaga \(0, 0\)/);
  });

  it('a non-GeoJSON response fails loudly instead of importing nothing', async () => {
    const { fetchImpl } = scripted([new Response('{"error":"maintenance"}', { status: 200 })]);
    await expect(new GeoJsonSourceAdapter(MALAGA_ROTATION_SOURCE, fetchImpl).fetchCity(MALAGA, context))
      .rejects.toThrow(/not a GeoJSON FeatureCollection/);
  });

  it('space-count wording variants', () => {
    expect(rotationSpaces('621 Plazas en Rotación.')).toBe(621);
    expect(rotationSpaces('Nº Plazas Rotación: 135.')).toBe(135);
    expect(rotationSpaces('443 plazas en rotacion')).toBe(443);
    expect(residentSpaces('955 plazas de residentes')).toBe(955);
    expect(residentSpaces('APARCAMIENTO RESIDENTES 218 PLAZAS')).toBe(218);
  });
});

describe('Overpass adapter', () => {
  it('splits the city into tiles and builds a bounded query', () => {
    const tiles = buildCityTiles(MALAGA.bbox, 0.08);
    expect(tiles).toHaveLength(6);
    expect(tiles[tiles.length - 1]).toMatchObject({ north: MALAGA.bbox.north, east: MALAGA.bbox.east });
    const query = buildTileQuery(tiles[0]);
    expect(query).toContain('[timeout:90]');
    expect(query).toContain('out meta geom;');
    expect(query).toContain('amenity"="parking_entrance');
  });

  const element = (id: number, tags: Record<string, string>) =>
    ({ type: 'node', id, lat: CENTER.latitude, lon: CENTER.longitude, tags, timestamp: '2024-05-01T10:00:00Z', version: 3, user: 'someone', uid: 42 });

  it('a failed tile makes the run incomplete; others still import', async () => {
    const tile = (elements: unknown[]) => new Response(JSON.stringify({ elements }), { status: 200 });
    const responses: (Response | Error)[] = [
      tile([element(1, { amenity: 'parking', fee: 'no' })]),
      new Response('', { status: 400 }),
    ];
    while (responses.length < 6) responses.push(tile([element(responses.length + 10, { amenity: 'parking' })]));
    const { fetchImpl } = scripted(responses);
    const adapter = new OverpassAdapter({ urls: ['https://overpass.test/api'], userAgent: 'test-agent/1', tileDegrees: 0.08, delayMs: 0, fetchImpl, sleep: noSleep }, ['malaga']);
    const result = await adapter.fetchCity(MALAGA, context);
    expect(result.complete).toBe(false);
    expect(result.warnings[0]).toMatch(/tile 2\/6 failed/);
    expect(result.records.map((r) => r.externalId)).toContain('n1');
    // Personal metadata from `out meta` is never kept.
    expect(JSON.stringify(result.records)).not.toMatch(/someone|uid/);
  });

  it('a runtime-error remark is treated as a failed (truncated) tile', async () => {
    const remark = new Response(JSON.stringify({ elements: [], remark: 'runtime error: Query timed out in "query" at line 3' }), { status: 200 });
    const ok = () => new Response(JSON.stringify({ elements: [] }), { status: 200 });
    const responses: Response[] = [remark, remark.clone(), remark.clone(), remark.clone(), ok(), ok(), ok(), ok(), ok()];
    const { fetchImpl } = scripted(responses);
    const adapter = new OverpassAdapter({ urls: ['https://overpass.test/api'], userAgent: 'test-agent/1', tileDegrees: 0.08, delayMs: 0, fetchImpl, sleep: noSleep }, ['malaga']);
    const result = await adapter.fetchCity(MALAGA, context);
    expect(result.complete).toBe(false);
    expect(result.warnings[0]).toMatch(/runtime error/);
  });

  it('a public garage mapped only by its entrance becomes a record; a bare door does not', async () => {
    const at = (id: number, metersNorth: number, tags: Record<string, string>) => {
      const position = offset(CENTER, metersNorth, 0);
      return { type: 'node', id, lat: position.latitude, lon: position.longitude, tags };
    };
    const elements = [
      at(1, 0, { amenity: 'parking', parking: 'underground', name: 'Centro' }),
      at(2, 20, { amenity: 'parking_entrance', fee: 'yes' }),
      at(3, 500, { amenity: 'parking_entrance', name: 'Muelle Uno' }),
      at(4, 1_000, { amenity: 'parking_entrance' }),
      at(5, 1_500, { amenity: 'parking_entrance', name: 'Vecinos', access: 'private' }),
    ];
    const responses = Array.from({ length: 6 }, (_, tile) =>
      new Response(JSON.stringify({ elements: tile === 0 ? elements : [] }), { status: 200 }));
    const { fetchImpl } = scripted(responses);
    const adapter = new OverpassAdapter({ urls: ['https://overpass.test/api'], userAgent: 'test-agent/1', tileDegrees: 0.08, delayMs: 0, fetchImpl, sleep: noSleep }, ['malaga']);
    const { records } = await adapter.fetchCity(MALAGA, context);
    expect(records.map((r) => r.externalId).sort()).toEqual(['n1', 'n3']);
    // No fee tag on the entrance → the fee stays unknown.
    expect(records.find((r) => r.externalId === 'n3')!.claim.claim).toBe('unknown');
    // The first garage keeps its own mapped entrance.
    expect(records.find((r) => r.externalId === 'n1')!.entrance).not.toBeNull();
  });

  it('links a mapped vehicle entrance to the nearest parking shape', () => {
    const garage = osmRecord('w5', CENTER, { parking: 'underground' });
    const street = osmRecord('w6', offset(CENTER, 5, 0), {}, { kind: 'street' });
    const elements = [
      parseOsmElement({ type: 'way', id: 5, center: { lat: CENTER.latitude, lon: CENTER.longitude }, tags: { amenity: 'parking' } })!,
      parseOsmElement({ type: 'way', id: 6, center: { lat: CENTER.latitude, lon: CENTER.longitude }, tags: { highway: 'residential' } })!,
    ];
    const entrance = offset(CENTER, 20, 0);
    attachEntrances([garage, street], elements, [entrance, offset(CENTER, 400, 0)]);
    expect(garage.entrance).toEqual(entrance);
    expect(garage.entranceSource).toBe('osm:amenity=parking_entrance');
    expect(street.entrance).toBeNull();
  });
});

describe('Valhalla matrix parsing (real response snapshot)', () => {
  it('reads times by target index', () => {
    const json = JSON.parse(fixture('valhalla-matrix.json'));
    expect(parseMatrixTimes(json, 2)).toEqual([502, 361]);
  });

  it('unreachable targets and malformed payloads yield nulls', () => {
    expect(parseMatrixTimes({ sources_to_targets: [[{ to_index: 0, time: null }, { to_index: 1, time: 10 }]] }, 2)).toEqual([null, 10]);
    expect(parseMatrixTimes({}, 2)).toEqual([null, null]);
  });
});

describe('extra sources config file', () => {
  it('the shipped template parses against the schema', () => {
    const sources = loadExtraSources(join(__dirname, '..', 'config', 'sources.example.json'));
    expect(sources).toHaveLength(1);
    const interpreted = sources[0].interpret({ id: 7, name: 'Garage', capacity: '120' }, null);
    expect(interpreted).toMatchObject({ externalId: '7', name: 'Garage', claim: 'paid', capacity: 120 });
  });
});

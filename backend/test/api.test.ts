import { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseParkingDetailResponse, parseParkingListResponse } from '../../shared/api/validate';
import { encodePolyline } from '../../shared/polyline';
import { buildServer } from '../src/api/server';
import { Db } from '../src/db/db';
import { runImport } from '../src/import/importRunner';
import { ValhallaClient } from '../src/routing/valhallaClient';
import { createTestDb, testConfig } from './helpers/db';
import {
  CENTER, FakeAdapter, MALAGA, NOW, OFFICIAL_DESCRIPTOR, OSM_DESCRIPTOR,
  officialRecord, offset, osmRecord, quietImport,
} from './helpers/records';

let db: Db;
let app: FastifyInstance;
const valhallaCalls: number[] = [];
let valhallaMode: 'ok' | 'down' = 'ok';

const fakeValhalla: ValhallaClient = {
  async status() {
    return valhallaMode === 'ok' ? { ok: true } : { ok: false, error: 'unreachable' };
  },
  async drivingTimes(_source, targets) {
    valhallaCalls.push(targets.length);
    if (valhallaMode === 'down') throw new Error('connect ECONNREFUSED');
    return targets.map((_, index) => 120 + index * 30);
  },
};

// A straight route running north from CENTER for ~2 km.
const ROUTE = [CENTER, offset(CENTER, 1_000, 0), offset(CENTER, 2_000, 0)];
const DESTINATION = ROUTE[2];

beforeAll(async () => {
  const config = testConfig();
  db = await createTestDb(config);
  const osm = new FakeAdapter(OSM_DESCRIPTOR);
  osm.set([
    // verified free, 40 m east of the route at 1 km
    osmRecord('w1', offset(CENTER, 1_000, 40), { fee: 'no', check_date: '2026-03-01', name: 'Verified free' }),
    // unverified free near the destination
    osmRecord('w2', offset(DESTINATION, 0, 120), { fee: 'no', name: 'Unverified free' }),
    // unknown fee right on the route
    osmRecord('w3', offset(CENTER, 500, 10), { name: 'Unknown fee' }),
    // paid near the destination
    osmRecord('w4', offset(DESTINATION, 50, 0), { fee: 'yes', name: 'Paid' }),
    // free but private
    osmRecord('w5', offset(CENTER, 1_200, 20), { fee: 'no', access: 'private', check_date: '2026-03-01', name: 'Private' }),
    // free at night only (paid now: Monday 12:00)
    osmRecord('w6', offset(CENTER, 1_500, 30), { fee: 'yes', 'fee:conditional': 'no @ (Mo-Fr 20:00-09:00)', check_date: '2026-03-01', name: 'Night free' }),
    // verified free but 3 km sideways — outside every radius, corridor and walk limit
    osmRecord('w7', offset(CENTER, 1_000, 3_000), { fee: 'no', check_date: '2026-03-01', name: 'Far away' }),
  ]);
  await runImport(db, osm, MALAGA, quietImport);
  const official = new FakeAdapter(OFFICIAL_DESCRIPTOR);
  official.set([officialRecord('77', offset(CENTER, -300, 0), 'paid')]);
  await runImport(db, official, MALAGA, quietImport);

  app = await buildServer({ db, config, valhalla: fakeValhalla, now: () => NOW });
});

afterAll(async () => {
  await app.close();
  await db.close();
});

const get = (url: string) => app.inject({ method: 'GET', url });
const names = (body: { items: { name: string | null }[] }) => body.items.map((item) => item.name);

describe('GET /health', () => {
  it('reports database, routing and sources', async () => {
    const response = await get('/health');
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({ status: 'ok', database: { ok: true }, routing: { configured: true, ok: true } });
    const ids = body.sources.map((source: { id: string }) => source.id);
    expect(ids).toEqual(expect.arrayContaining(['osm', 'malaga-aparcamientos-rotacion', 'malaga-sare-zones', 'operator-feed']));
    const sare = body.sources.find((source: { id: string }) => source.id === 'malaga-sare-zones');
    expect(sare).toMatchObject({ connection: 'unavailable', enabled: false });
  });
});

describe('GET /parking/nearby', () => {
  it('returns parkings within the radius, nearest first, matching the shared contract', async () => {
    const response = await get(`/parking/nearby?lat=${CENTER.latitude}&lon=${CENTER.longitude}&radius=700`);
    expect(response.statusCode).toBe(200);
    const parsed = parseParkingListResponse(response.json());
    expect(parsed).not.toBeNull();
    expect(parsed!.dropped).toBe(0);
    const items = parsed!.response.items;
    expect(items.map((item) => item.name)).toEqual(['Official 77', 'Unknown fee']);
    expect(items[0].distanceMeters).toBeLessThan(items[1].distanceMeters!);
    expect(items.every((item) => item.occupancy.realtime === false)).toBe(true);
    expect(parsed!.response.attribution.join(' ')).toMatch(/OpenStreetMap/);
  });

  it('the free filter excludes unknown, paid, private and unverified parkings', async () => {
    const strict = (await get(`/parking/nearby?lat=${CENTER.latitude}&lon=${CENTER.longitude}&radius=2500&filter=free`)).json();
    expect(names(strict)).toEqual(['Verified free']);
    const lenient = (await get(`/parking/nearby?lat=${CENTER.latitude}&lon=${CENTER.longitude}&radius=2500&filter=free&includeUnverified=true`)).json();
    expect(names(lenient)).toEqual(['Verified free', 'Unverified free']);
  });

  it('evaluates conditional parkings at the arrival time', async () => {
    const tonight = encodeURIComponent('2026-10-12T19:30:00Z'); // Monday 21:30 local
    const body = (await get(`/parking/nearby?lat=${CENTER.latitude}&lon=${CENTER.longitude}&radius=2500&filter=free&arrival=${tonight}`)).json();
    expect(names(body)).toEqual(['Verified free', 'Night free']);
    const night = body.items.find((item: { name: string }) => item.name === 'Night free');
    expect(night.evaluation).toMatchObject({ verdict: 'free', verified: true });
  });

  it('restricted parkings appear only on request', async () => {
    const without = (await get(`/parking/nearby?lat=${CENTER.latitude}&lon=${CENTER.longitude}&radius=2500`)).json();
    expect(names(without)).not.toContain('Private');
    const withRestricted = (await get(`/parking/nearby?lat=${CENTER.latitude}&lon=${CENTER.longitude}&radius=2500&includeRestricted=true`)).json();
    expect(names(withRestricted)).toContain('Private');
    // Customer car parks have their own switch; it never brings private ones.
    const withCustomers = (await get(`/parking/nearby?lat=${CENTER.latitude}&lon=${CENTER.longitude}&radius=2500&includeCustomers=true`)).json();
    expect(names(withCustomers)).not.toContain('Private');
  });

  it('rejects invalid or excessive input', async () => {
    expect((await get('/parking/nearby?lat=91&lon=0')).statusCode).toBe(400);
    expect((await get('/parking/nearby?lat=36.7&lon=-4.4&radius=99999')).statusCode).toBe(400);
    expect((await get('/parking/nearby?lat=36.7&lon=-4.4&limit=100000')).statusCode).toBe(400);
    expect((await get('/parking/nearby?lat=36.7&lon=-4.4&filter=cheap')).statusCode).toBe(400);
    expect((await get('/parking/nearby?lat=36.7&lon=-4.4&arrival=2030-01-01T00:00:00Z')).statusCode).toBe(400);
    const body = (await get('/parking/nearby?lat=abc&lon=0')).json();
    expect(body.error).toBe('bad_request');
  });
});

describe('GET /parking/search (bbox)', () => {
  it('returns parkings inside the box', async () => {
    const south = CENTER.latitude - 0.001;
    const north = CENTER.latitude + 0.016; // ~1.8 km: excludes the destination cluster
    const response = await get(`/parking/search?south=${south}&west=-4.4225&north=${north}&east=-4.4205`);
    expect(response.statusCode).toBe(200);
    const parsed = parseParkingListResponse(response.json());
    expect(parsed!.response.items.map((item) => item.name).sort()).toEqual(['Night free', 'Unknown fee', 'Verified free']);
  });

  it('refuses boxes that are too large', async () => {
    const response = await get('/parking/search?south=36&west=-5&north=37&east=-4');
    expect(response.statusCode).toBe(400);
    expect(response.json().message).toMatch(/zoom in/);
  });
});

describe('POST /parking/along-route', () => {
  const post = (payload: unknown) => app.inject({ method: 'POST', url: '/parking/along-route', payload: payload as object });

  it('finds eligible parkings in the corridor and near the destination, ranked, with routed times', async () => {
    valhallaMode = 'ok';
    valhallaCalls.length = 0;
    const response = await post({
      route: { polyline6: encodePolyline(ROUTE, 6) },
      routeDurationSeconds: 300,
      destination: DESTINATION,
      filter: 'free',
      includeUnverifiedFree: true,
      corridorMeters: 150,
      destinationRadiusMeters: 400,
    });
    expect(response.statusCode).toBe(200);
    const parsed = parseParkingListResponse(response.json());
    expect(parsed).not.toBeNull();
    const items = parsed!.response.items;
    expect(items.map((item) => item.name).sort()).toEqual(['Unverified free', 'Verified free']);
    expect(valhallaCalls).toEqual([2]);
    for (const item of items) {
      expect(item.route).toMatchObject({ driveSecondsKind: 'routed' });
      expect(item.why.length).toBeGreaterThan(0);
    }
  });

  it('falls back to geometric estimates when routing is down', async () => {
    valhallaMode = 'down';
    const response = await post({
      route: { coordinates: ROUTE },
      routeDurationSeconds: 300,
      filter: 'free',
      includeUnverifiedFree: true,
    });
    expect(response.statusCode).toBe(200);
    const items = response.json().items;
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item: { route: { driveSecondsKind: string } }) => item.route.driveSecondsKind === 'estimated')).toBe(true);
    expect(items[0].why.join(' ')).toMatch(/estimated/);
    valhallaMode = 'ok';
  });

  it('respects the walking limit to the destination', async () => {
    const response = await post({
      route: { coordinates: ROUTE },
      destination: DESTINATION,
      filter: 'free',
      includeUnverifiedFree: true,
      maxWalkMeters: 300,
    });
    expect(response.json().items.map((item: { name: string }) => item.name)).toEqual(['Unverified free']);
  });

  it('validates the route payload', async () => {
    expect((await post({ route: {} })).statusCode).toBe(400);
    expect((await post({ route: { polyline6: '!!!' } })).statusCode).toBe(400);
    expect((await post({ route: { coordinates: [CENTER] } })).statusCode).toBe(400);
    expect((await post({ route: { coordinates: ROUTE }, corridorMeters: 50_000 })).statusCode).toBe(400);
    expect((await post({ route: { coordinates: ROUTE }, unexpected: true })).statusCode).toBe(400);
    const farAway = [{ latitude: 36.7, longitude: -4.4 }, { latitude: 40.4, longitude: -3.7 }];
    const tooLong = await post({ route: { coordinates: farAway } });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().message).toMatch(/too long/);
  });

  it('rejects oversized bodies', async () => {
    const huge = { route: { polyline6: 'a'.repeat(600_000) } };
    expect((await post(huge)).statusCode).toBe(413);
  });
});

describe('GET /parking/:id', () => {
  it('returns details with sources and history', async () => {
    const list = (await get(`/parking/nearby?lat=${CENTER.latitude}&lon=${CENTER.longitude}&radius=2500&filter=free`)).json();
    const id = list.items[0].id;
    const response = await get(`/parking/${id}`);
    expect(response.statusCode).toBe(200);
    const detail = parseParkingDetailResponse(response.json());
    expect(detail).not.toBeNull();
    expect(detail!.parking.fee.sources[0]).toMatchObject({ sourceId: 'osm', license: 'ODbL-1.0' });
    expect(detail!.history[0]).toMatchObject({ newStatus: 'confirmed_free', actor: 'import:osm' });
  });

  it('404 for unknown or malformed ids', async () => {
    expect((await get('/parking/00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    expect((await get('/parking/not-a-uuid')).statusCode).toBe(404);
  });
});

describe('unknown routes', () => {
  it('return a JSON 404', async () => {
    const response = await get('/nope');
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: 'not_found' });
  });
});

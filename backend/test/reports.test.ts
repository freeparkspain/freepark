import { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/api/server';
import { hashInstallId } from '../src/api/routes/reports';
import { Db } from '../src/db/db';
import { runImport } from '../src/import/importRunner';
import { createTestDb, testConfig } from './helpers/db';
import {
  CENTER, FakeAdapter, MALAGA, NOW, OFFICIAL_DESCRIPTOR, OSM_DESCRIPTOR,
  officialRecord, offset, osmRecord, quietImport,
} from './helpers/records';

const config = testConfig({ REPORTS_PER_HOUR: '3', REPORTS_PER_IP_PER_HOUR: '1000' });
const ADMIN = { authorization: `Bearer ${config.ADMIN_TOKEN}`, 'x-moderator': 'ana' };

let db: Db;
let app: FastifyInstance;
let paidGarageId: string;
let likelyFreeId: string;

beforeAll(async () => {
  db = await createTestDb(config);
  app = await buildServer({ db, config, valhalla: null, now: () => NOW });
});

afterAll(async () => {
  await app.close();
  await db.close();
});

beforeEach(async () => {
  await db.exec(`TRUNCATE parkings, parking_source_records, parking_status_history, user_reports,
    moderation_decisions, import_runs RESTART IDENTITY CASCADE`);
  const official = new FakeAdapter(OFFICIAL_DESCRIPTOR);
  official.set([officialRecord('5', CENTER, 'paid')]);
  await runImport(db, official, MALAGA, quietImport);
  const osm = new FakeAdapter(OSM_DESCRIPTOR);
  osm.set([osmRecord('w9', offset(CENTER, 500, 0), { fee: 'no', name: 'Likely free' })]);
  await runImport(db, osm, MALAGA, quietImport);
  const rows = (await db.query<{ id: string; name: string }>('SELECT id, name FROM parkings')).rows;
  paidGarageId = rows.find((row) => row.name === 'Official 5')!.id;
  likelyFreeId = rows.find((row) => row.name === 'Likely free')!.id;
});

const report = (body: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: '/parking/reports', payload: body });

const installId = (n: number) => `install-${n.toString().padStart(4, '0')}-abcdefgh`;
const status = async (id: string) =>
  (await db.query<{ fee_status: string }>('SELECT fee_status FROM parkings WHERE id = $1', [id])).rows[0].fee_status;

describe('POST /parking/reports — validation', () => {
  it('rejects malformed reports', async () => {
    const valid = { parkingId: paidGarageId, reportedStatus: 'free', installId: installId(1) };
    expect((await report({ ...valid, reportedStatus: 'cheap' })).statusCode).toBe(400);
    expect((await report({ ...valid, parkingId: 'nope' })).statusCode).toBe(400);
    expect((await report({ ...valid, installId: 'short' })).statusCode).toBe(400);
    expect((await report({ ...valid, comment: 'x'.repeat(501) })).statusCode).toBe(400);
    expect((await report({ ...valid, observedAt: new Date(NOW + 3_600_000).toISOString() })).statusCode).toBe(400);
    expect((await report({ ...valid, observedAt: new Date(NOW - 40 * 86_400_000).toISOString() })).statusCode).toBe(400);
    expect((await report({ ...valid, extra: 1 })).statusCode).toBe(400);
    expect((await report({ ...valid, parkingId: '00000000-0000-4000-8000-000000000000' })).statusCode).toBe(404);
  });

  it('stores a pending report without changing the status, and never the raw install id', async () => {
    const response = await report({
      parkingId: paidGarageId, reportedStatus: 'free', installId: installId(1),
      comment: 'Sign says free\u0007 on Sundays',
    });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({ status: 'pending' });
    expect(await status(paidGarageId)).toBe('paid');
    const stored = (await db.query<{ reporter_hash: string; comment: string }>('SELECT reporter_hash, comment FROM user_reports')).rows[0];
    expect(stored.reporter_hash).toBe(hashInstallId(installId(1), config.reportHashSalt));
    expect(stored.reporter_hash).not.toContain('install');
    expect(stored.comment).toBe('Sign says free on Sundays');
  });

  it('rejects a duplicate report for the same parking within 24 h', async () => {
    const body = { parkingId: paidGarageId, reportedStatus: 'free', installId: installId(1) };
    expect((await report(body)).statusCode).toBe(202);
    expect((await report(body)).statusCode).toBe(409);
  });

  it('limits reports per install per hour', async () => {
    const parkings = (await db.query<{ id: string }>('SELECT id FROM parkings')).rows.map((row) => row.id);
    // Only two parkings exist; create one more to exceed the quota of 3.
    const osm = new FakeAdapter(OSM_DESCRIPTOR);
    osm.set([
      osmRecord('w9', offset(CENTER, 500, 0), { fee: 'no', name: 'Likely free' }),
      osmRecord('w10', offset(CENTER, 900, 0), { fee: 'no' }),
      osmRecord('w11', offset(CENTER, 1_300, 0), { fee: 'no' }),
    ]);
    await runImport(db, osm, MALAGA, quietImport);
    const all = (await db.query<{ id: string }>('SELECT id FROM parkings')).rows.map((row) => row.id);
    expect(all.length).toBeGreaterThan(parkings.length);
    const codes = [];
    for (const id of all) codes.push((await report({ parkingId: id, reportedStatus: 'paid', installId: installId(7) })).statusCode);
    expect(codes).toEqual([202, 202, 202, 429]);
  });
});

describe('moderation', () => {
  const decide = (id: string, decision: 'approve' | 'reject', headers = ADMIN) =>
    app.inject({ method: 'POST', url: `/admin/reports/${id}/decision`, headers, payload: { decision } });

  it('requires the admin token, and is disabled without one', async () => {
    expect((await app.inject({ method: 'GET', url: '/admin/reports' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/admin/reports', headers: { authorization: 'Bearer wrong-token-wrong-token-xx' } })).statusCode).toBe(401);
    const disabled = await buildServer({ db, config: { ...config, ADMIN_TOKEN: undefined }, valhalla: null, now: () => NOW });
    const response = await disabled.inject({ method: 'GET', url: '/admin/reports', headers: ADMIN });
    expect(response.statusCode).toBe(503);
    expect(response.json().error).toBe('moderation_disabled');
    await disabled.close();
  });

  it('the per-IP report limit applies across install ids', async () => {
    const limited = await buildServer({ db, config: { ...config, REPORTS_PER_IP_PER_HOUR: 2 }, valhalla: null, now: () => NOW });
    const codes = [];
    for (const n of [1, 2, 3]) {
      codes.push((await limited.inject({ method: 'POST', url: '/parking/reports',
        payload: { parkingId: likelyFreeId, reportedStatus: 'paid', installId: installId(n) } })).statusCode);
    }
    expect(codes).toEqual([202, 202, 429]);
    await limited.close();
  });

  it('one approved report cannot overwrite an official status → needs_review', async () => {
    const id = (await report({ parkingId: paidGarageId, reportedStatus: 'free', installId: installId(1) })).json().id;
    const listed = await app.inject({ method: 'GET', url: '/admin/reports', headers: ADMIN });
    expect(listed.json().items[0]).toMatchObject({ id, reportedStatus: 'free', currentStatus: 'paid' });
    const decided = await decide(id, 'approve');
    expect(decided.statusCode).toBe(200);
    expect(decided.json().status).toBe('needs_review');
    const history = (await db.query<{ actor: string; new_status: string }>(
      'SELECT actor, new_status FROM parking_status_history WHERE parking_id = $1 ORDER BY id DESC LIMIT 1', [paidGarageId],
    )).rows[0];
    expect(history).toEqual({ actor: 'moderator:ana', new_status: 'needs_review' });
  });

  it('a rejected report changes nothing', async () => {
    const id = (await report({ parkingId: paidGarageId, reportedStatus: 'free', installId: installId(1) })).json().id;
    expect((await decide(id, 'reject')).json().status).toBe('paid');
    expect((await decide(id, 'reject')).statusCode).toBe(404); // already moderated
  });

  it('two independent approved reports confirm an unverified OSM claim', async () => {
    const a = (await report({ parkingId: likelyFreeId, reportedStatus: 'free', installId: installId(1) })).json().id;
    const b = (await report({ parkingId: likelyFreeId, reportedStatus: 'free', installId: installId(2) })).json().id;
    expect(await status(likelyFreeId)).toBe('likely_free');
    await decide(a, 'approve');
    expect(await status(likelyFreeId)).toBe('likely_free');
    await decide(b, 'approve');
    expect(await status(likelyFreeId)).toBe('confirmed_free');
  });

  it('three pending disputes flag a parking for review without changing its claim', async () => {
    for (const n of [1, 2]) await report({ parkingId: likelyFreeId, reportedStatus: 'paid', installId: installId(n) });
    expect(await status(likelyFreeId)).toBe('likely_free');
    await report({ parkingId: likelyFreeId, reportedStatus: 'paid', installId: installId(3) });
    expect(await status(likelyFreeId)).toBe('needs_review');
    const queue = await app.inject({ method: 'GET', url: '/admin/parkings/needs-review', headers: ADMIN });
    expect(queue.json().items.map((item: { id: string }) => item.id)).toContain(likelyFreeId);
  });

  it('a moderator decision resolves a dispute, validated and audited', async () => {
    const id = (await report({ parkingId: paidGarageId, reportedStatus: 'free', installId: installId(1) })).json().id;
    await decide(id, 'approve');
    expect(await status(paidGarageId)).toBe('needs_review');

    const bad = await app.inject({
      method: 'POST', url: `/admin/parkings/${paidGarageId}/decision`, headers: ADMIN,
      payload: { claim: 'conditional', feeRule: { base: 'paid', overrides: [{ claim: 'free', schedule: 'whenever' }] }, reason: 'checked' },
    });
    expect(bad.statusCode).toBe(400);

    const decided = await app.inject({
      method: 'POST', url: `/admin/parkings/${paidGarageId}/decision`, headers: ADMIN,
      payload: { claim: 'conditional', feeRule: { base: 'paid', overrides: [{ claim: 'free', schedule: 'Su' }] }, reason: 'Visited: free on Sundays only' },
    });
    expect(decided.statusCode).toBe(200);
    expect(decided.json().status).toBe('conditional');

    const detail = (await app.inject({ method: 'GET', url: `/parking/${paidGarageId}` })).json();
    expect(detail.parking.fee.status).toBe('conditional');
    expect(detail.history[0].actor).toBe('moderator'); // identity hidden publicly
  });
});

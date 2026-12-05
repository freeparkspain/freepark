import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Db } from '../src/db/db';
import { runImport } from '../src/import/importRunner';
import { createTestDb } from './helpers/db';
import {
  CENTER, FakeAdapter, MALAGA, OFFICIAL_DESCRIPTOR, OSM_DESCRIPTOR,
  officialRecord, offset, osmRecord, quietImport,
} from './helpers/records';

let db: Db;

beforeAll(async () => {
  db = await createTestDb();
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec(`TRUNCATE parkings, parking_source_records, parking_status_history, user_reports,
    moderation_decisions, import_runs RESTART IDENTITY CASCADE`);
});

const count = async (sql: string) => Number((await db.query<{ n: number }>(sql)).rows[0].n);

describe('idempotent import', () => {
  it('re-running the same import creates no duplicates', async () => {
    const osm = new FakeAdapter(OSM_DESCRIPTOR);
    osm.set([
      osmRecord('w1', CENTER, { fee: 'no' }),
      osmRecord('w2', offset(CENTER, 300, 0), { fee: 'yes' }),
      osmRecord('n3', offset(CENTER, 0, 300), {}),
    ]);

    const first = await runImport(db, osm, MALAGA, quietImport);
    expect(first).toMatchObject({ status: 'success', created: 3, updated: 0, unchanged: 0 });

    const second = await runImport(db, osm, MALAGA, quietImport);
    expect(second).toMatchObject({ status: 'success', created: 0, updated: 0, unchanged: 3, deactivated: 0 });

    expect(await count('SELECT count(*)::int AS n FROM parkings')).toBe(3);
    expect(await count('SELECT count(*)::int AS n FROM parking_source_records')).toBe(3);
  });

  it('a changed record is updated in place and re-resolved', async () => {
    const osm = new FakeAdapter(OSM_DESCRIPTOR);
    osm.set([osmRecord('w1', CENTER, { fee: 'no' })]);
    await runImport(db, osm, MALAGA, quietImport);
    osm.set([osmRecord('w1', CENTER, { fee: 'yes' })]);
    const summary = await runImport(db, osm, MALAGA, quietImport);
    expect(summary).toMatchObject({ created: 0, updated: 1 });
    const row = (await db.query<{ fee_status: string }>('SELECT fee_status FROM parkings')).rows[0];
    expect(row.fee_status).toBe('paid');
    expect(await count('SELECT count(*)::int AS n FROM parking_status_history')).toBe(2);
  });

  it('records missing from a complete run are deactivated, then hidden', async () => {
    const osm = new FakeAdapter(OSM_DESCRIPTOR);
    osm.set([osmRecord('w1', CENTER, { fee: 'no' }), osmRecord('w2', offset(CENTER, 300, 0), { fee: 'no' })]);
    await runImport(db, osm, MALAGA, quietImport);
    osm.set([osmRecord('w1', CENTER, { fee: 'no' })]);
    const summary = await runImport(db, osm, MALAGA, quietImport);
    expect(summary.deactivated).toBe(1);
    const gone = (await db.query<{ fee_status: string }>(
      `SELECT p.fee_status FROM parkings p WHERE p.osm_ref = 'w2'`,
    )).rows[0];
    expect(gone.fee_status).toBe('unknown');
  });

  it('an incomplete run never deactivates', async () => {
    const osm = new FakeAdapter(OSM_DESCRIPTOR);
    osm.set([osmRecord('w1', CENTER, { fee: 'no' }), osmRecord('w2', offset(CENTER, 300, 0), { fee: 'no' })]);
    await runImport(db, osm, MALAGA, quietImport);
    osm.set([osmRecord('w1', CENTER, { fee: 'no' })], false);
    const summary = await runImport(db, osm, MALAGA, quietImport);
    expect(summary).toMatchObject({ status: 'partial', deactivated: 0 });
    expect(await count('SELECT count(*)::int AS n FROM parking_source_records WHERE active')).toBe(2);
  });

  it('a suspicious drop in record count does not deactivate', async () => {
    const osm = new FakeAdapter(OSM_DESCRIPTOR);
    osm.set(Array.from({ length: 12 }, (_, i) => osmRecord(`w${i + 1}`, offset(CENTER, i * 200, 0), { fee: 'no' })));
    await runImport(db, osm, MALAGA, quietImport);
    osm.set([osmRecord('w1', CENTER, { fee: 'no' })]);
    const summary = await runImport(db, osm, MALAGA, quietImport);
    expect(summary.status).toBe('partial');
    expect(summary.deactivated).toBe(0);
    expect(summary.warnings.join(' ')).toMatch(/Suspicious drop/);
  });

  it('a failed fetch keeps existing data and marks the source in error', async () => {
    const osm = new FakeAdapter(OSM_DESCRIPTOR);
    osm.set([osmRecord('w1', CENTER, { fee: 'no' })]);
    await runImport(db, osm, MALAGA, quietImport);
    osm.next = new Error('HTTP 504 from overpass');
    const summary = await runImport(db, osm, MALAGA, quietImport);
    expect(summary.status).toBe('failed');
    expect(await count('SELECT count(*)::int AS n FROM parking_source_records WHERE active')).toBe(1);
    const source = (await db.query<{ connection: string; last_error: string }>(`SELECT connection, last_error FROM data_sources WHERE id = 'osm'`)).rows[0];
    expect(source.connection).toBe('error');
    expect(source.last_error).toMatch(/504/);
  });
});

describe('cross-source linking and resolution', () => {
  it('an official record next to an OSM car park links to the same parking', async () => {
    const osm = new FakeAdapter(OSM_DESCRIPTOR);
    osm.set([osmRecord('w10', CENTER, { parking: 'underground', fee: 'yes' })]);
    await runImport(db, osm, MALAGA, quietImport);

    const official = new FakeAdapter(OFFICIAL_DESCRIPTOR);
    official.set([officialRecord('4', offset(CENTER, 30, 20), 'paid')]);
    const summary = await runImport(db, official, MALAGA, quietImport);
    expect(summary.created).toBe(1);

    expect(await count('SELECT count(*)::int AS n FROM parkings')).toBe(1);
    const parking = (await db.query<{ fee_status: string; verified: boolean }>('SELECT fee_status, verified FROM parkings')).rows[0];
    expect(parking).toEqual({ fee_status: 'paid', verified: true });
  });

  it('two different OSM elements are never merged, even when adjacent', async () => {
    const osm = new FakeAdapter(OSM_DESCRIPTOR);
    osm.set([osmRecord('w20', CENTER, { fee: 'no' }), osmRecord('w21', offset(CENTER, 10, 0), { fee: 'yes' })]);
    await runImport(db, osm, MALAGA, quietImport);
    expect(await count('SELECT count(*)::int AS n FROM parkings')).toBe(2);
  });

  it('official "paid" vs OSM "free" on the same parking → needs_review', async () => {
    const osm = new FakeAdapter(OSM_DESCRIPTOR);
    osm.set([osmRecord('w30', CENTER, { parking: 'multi-storey', fee: 'no' })]);
    await runImport(db, osm, MALAGA, quietImport);
    const official = new FakeAdapter(OFFICIAL_DESCRIPTOR);
    official.set([officialRecord('9', offset(CENTER, 15, 0), 'paid')]);
    await runImport(db, official, MALAGA, quietImport);

    const parking = (await db.query<{ fee_status: string; moderation_status: string; fee_info: { conflicts: string[] } }>(
      'SELECT fee_status, moderation_status, fee_info FROM parkings',
    )).rows[0];
    expect(parking.fee_status).toBe('needs_review');
    expect(parking.moderation_status).toBe('needs_review');
    expect(parking.fee_info.conflicts.length).toBe(2);
  });

  it('far-apart official and OSM records stay separate parkings', async () => {
    const osm = new FakeAdapter(OSM_DESCRIPTOR);
    osm.set([osmRecord('w40', CENTER, { parking: 'underground', fee: 'yes' })]);
    await runImport(db, osm, MALAGA, quietImport);
    const official = new FakeAdapter(OFFICIAL_DESCRIPTOR);
    official.set([officialRecord('11', offset(CENTER, 500, 0), 'paid')]);
    await runImport(db, official, MALAGA, quietImport);
    expect(await count('SELECT count(*)::int AS n FROM parkings')).toBe(2);
  });
});

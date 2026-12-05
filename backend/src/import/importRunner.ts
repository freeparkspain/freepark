import { createHash } from 'node:crypto';
import { CityConfig } from '../../../shared/cities';
import { ParkingKind } from '../../../shared/parking/model';
import { Db } from '../db/db';
import { Logger } from '../sources/http';
import { NormalizedSourceRecord, SourceAdapter, SourceDescriptor } from '../sources/types';
import { resolveMany } from '../services/resolveService';

// ─── Idempotent import ────────────────────────────────────────────────────────
// Upserts by (source_id, external_id): re-running an import never creates
// duplicates. Records missing from a COMPLETE, sane run are deactivated (kept
// for audit, ignored by the resolver). Every touched parking is re-resolved.

export interface ImportSummary {
  runId:       number;
  sourceId:    string;
  cityId:      string;
  status:      'success' | 'partial' | 'failed';
  fetched:     number;
  created:     number;
  updated:     number;
  unchanged:   number;
  deactivated: number;
  rejected:    number;
  warnings:    string[];
  error:       string | null;
  resolved:    number;
  statusChanges: number;
}

const GARAGE_KINDS = new Set<ParkingKind>(['garage', 'multi_storey', 'underground', 'rooftop']);

export function kindsCompatible(a: ParkingKind, b: ParkingKind): boolean {
  if (a === b) return true;
  if (a === 'unknown' || b === 'unknown' || a === 'other' || b === 'other') return true;
  return GARAGE_KINDS.has(a) && GARAGE_KINDS.has(b);
}

export function contentHash(record: NormalizedSourceRecord): string {
  const payload = JSON.stringify({
    claim: record.claim,
    raw: record.raw,
    geometry: record.geometry,
    entrance: record.entrance,
    kind: record.kind,
    name: record.name,
    address: record.address,
    observedAt: record.observedAt,
    surveyedAt: record.surveyedAt,
  });
  return createHash('sha256').update(payload).digest('hex');
}

/** A complete run that suddenly returns far fewer records is treated as suspect. */
export const SUSPICIOUS_DROP_RATIO = 0.5;
const SUSPICIOUS_DROP_MIN_PREVIOUS = 10;

type UpsertAction = 'created' | 'updated' | 'unchanged' | 'reactivated';

async function findOrCreateParking(
  tx: Db,
  record: NormalizedSourceRecord,
  source: SourceDescriptor,
  cityId: string,
): Promise<string> {
  if (record.osmRef) {
    const byRef = await tx.query<{ id: string }>('SELECT id FROM parkings WHERE osm_ref = $1', [record.osmRef]);
    if (byRef.rows[0]) return byRef.rows[0].id;
  }

  if (source.matchRadiusMeters > 0) {
    // Candidates near the record; distance measured to the parking SHAPE so a
    // large car park whose centroid is far from the official point still matches.
    const candidates = await tx.query<{ id: string; kind: ParkingKind; osm_ref: string | null; distance: number }>(
      `SELECT p.id, p.kind, p.osm_ref,
              ST_Distance(p.geom::geography, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography) AS distance
         FROM parkings p
        WHERE p.city_id = $1
          AND ST_DWithin(p.centroid, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, $4 + 300)
        ORDER BY distance
        LIMIT 10`,
      [cityId, record.position.longitude, record.position.latitude, source.matchRadiusMeters],
    );
    const match = candidates.rows.find((row) =>
      Number(row.distance) <= source.matchRadiusMeters
      && kindsCompatible(row.kind, record.kind)
      // Never merge two different OSM elements into one parking.
      && (!record.osmRef || row.osm_ref === null));
    if (match) {
      if (record.osmRef) await tx.query('UPDATE parkings SET osm_ref = $2 WHERE id = $1', [match.id, record.osmRef]);
      return match.id;
    }
  }

  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO parkings (city_id, kind, name, address, geom, centroid, osm_ref)
     VALUES ($1, $2, $3, $4, ST_SetSRID(ST_GeomFromGeoJSON($5), 4326),
             ST_SetSRID(ST_MakePoint($6, $7), 4326)::geography, $8)
     RETURNING id`,
    [cityId, record.kind, record.name, record.address, JSON.stringify(record.geometry),
      record.position.longitude, record.position.latitude, record.osmRef],
  );
  return inserted.rows[0].id;
}

async function upsertRecord(
  tx: Db,
  record: NormalizedSourceRecord,
  source: SourceDescriptor,
  cityId: string,
  runId: number,
  fetchedAt: string,
): Promise<{ action: UpsertAction; parkingId: string }> {
  const hash = contentHash(record);
  const existing = await tx.query<{ id: number; parking_id: string; content_hash: string; active: boolean }>(
    'SELECT id, parking_id, content_hash, active FROM parking_source_records WHERE source_id = $1 AND external_id = $2',
    [source.id, record.externalId],
  );
  const row = existing.rows[0];

  if (row && row.content_hash === hash) {
    await tx.query(
      'UPDATE parking_source_records SET fetched_at = $2, active = true, last_import_run_id = $3 WHERE id = $1',
      [row.id, fetchedAt, runId],
    );
    return { action: row.active ? 'unchanged' : 'reactivated', parkingId: row.parking_id };
  }

  const values = [
    JSON.stringify(record.claim), JSON.stringify(record.raw), JSON.stringify(record.geometry),
    record.position.longitude, record.position.latitude,
    record.entrance?.longitude ?? null, record.entrance?.latitude ?? null, record.entranceSource,
    record.kind, record.name, record.address, record.sourceUrl, hash,
    record.observedAt, record.surveyedAt, fetchedAt, runId,
  ];

  if (row) {
    await tx.query(
      `UPDATE parking_source_records SET
         claim = $2::jsonb, raw = $3::jsonb, geom = ST_SetSRID(ST_GeomFromGeoJSON($4), 4326),
         position = ST_SetSRID(ST_MakePoint($5, $6), 4326)::geography,
         entrance = CASE WHEN $7::float8 IS NULL THEN NULL ELSE ST_SetSRID(ST_MakePoint($7, $8), 4326)::geography END,
         entrance_source = $9, kind = $10, name = $11, address = $12, source_url = $13, content_hash = $14,
         observed_at = $15, surveyed_at = $16, fetched_at = $17, last_changed_at = $17,
         active = true, last_import_run_id = $18
       WHERE id = $1`,
      [row.id, ...values],
    );
    return { action: 'updated', parkingId: row.parking_id };
  }

  const parkingId = await findOrCreateParking(tx, record, source, cityId);
  await tx.query(
    `INSERT INTO parking_source_records (
       parking_id, source_id, external_id, claim, raw, geom, position, entrance, entrance_source,
       kind, name, address, source_url, content_hash, observed_at, surveyed_at, fetched_at,
       first_seen_at, last_changed_at, last_import_run_id)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, ST_SetSRID(ST_GeomFromGeoJSON($6), 4326),
             ST_SetSRID(ST_MakePoint($7, $8), 4326)::geography,
             CASE WHEN $9::float8 IS NULL THEN NULL ELSE ST_SetSRID(ST_MakePoint($9, $10), 4326)::geography END,
             $11, $12, $13, $14, $15, $16, $17, $18, $19, $19, $19, $20)`,
    [parkingId, source.id, record.externalId, ...values],
  );
  return { action: 'created', parkingId };
}

/**
 * Rebuild a parking's descriptive attributes from its active source records:
 * geometry and entrance from OSM when available (best shapes), name and
 * address from the most reliable source that states them.
 */
export async function refreshParkingAttributes(tx: Db, parkingId: string): Promise<void> {
  const records = await tx.query<{
    id: number; source_id: string; kind: ParkingKind; name: string | null; address: string | null;
    has_entrance: boolean; reliability: number; npoints: number;
  }>(
    `SELECT r.id, r.source_id, r.kind, r.name, r.address, r.entrance IS NOT NULL AS has_entrance,
            s.reliability, ST_NPoints(r.geom) AS npoints
       FROM parking_source_records r JOIN data_sources s ON s.id = r.source_id
      WHERE r.parking_id = $1 AND r.active`,
    [parkingId],
  );
  if (records.rows.length === 0) return;
  const byShape = [...records.rows].sort((a, b) =>
    Number(b.source_id === 'osm') - Number(a.source_id === 'osm') || Number(b.npoints) - Number(a.npoints));
  const byReliability = [...records.rows].sort((a, b) => Number(b.reliability) - Number(a.reliability));
  const shape = byShape[0];
  const name = byReliability.find((r) => r.name)?.name ?? null;
  const address = byReliability.find((r) => r.address)?.address ?? null;
  const kind = byShape.find((r) => r.kind !== 'unknown')?.kind ?? 'unknown';
  const entranceRecord = byShape.find((r) => r.has_entrance) ?? null;

  await tx.query(
    `UPDATE parkings p SET
       geom = r.geom, centroid = r.position, name = $3, address = $4, kind = $5,
       entrance = e.entrance, entrance_source = e.entrance_source, updated_at = now()
     FROM parking_source_records r
     LEFT JOIN parking_source_records e ON e.id = $6
     WHERE p.id = $1 AND r.id = $2`,
    [parkingId, shape.id, name, address, kind, entranceRecord?.id ?? null],
  );
}

export async function runImport(
  db: Db,
  adapter: SourceAdapter,
  city: CityConfig,
  options: { logger: Logger; nowMs?: () => number; signal?: AbortSignal; batchSize?: number },
): Promise<ImportSummary> {
  const now = options.nowMs ?? Date.now;
  const source = adapter.descriptor;
  const { logger } = options;
  const run = await db.query<{ id: number }>(
    'INSERT INTO import_runs (source_id, city_id, started_at) VALUES ($1, $2, $3) RETURNING id',
    [source.id, city.id, new Date(now()).toISOString()],
  );
  const runId = Number(run.rows[0].id);
  const summary: ImportSummary = {
    runId, sourceId: source.id, cityId: city.id, status: 'failed',
    fetched: 0, created: 0, updated: 0, unchanged: 0, deactivated: 0, rejected: 0,
    warnings: [], error: null, resolved: 0, statusChanges: 0,
  };

  const finish = async () => {
    await db.query(
      `UPDATE import_runs SET finished_at = $2, status = $3, fetched = $4, created = $5, updated = $6,
         unchanged = $7, deactivated = $8, rejected = $9, error = $10 WHERE id = $1`,
      [runId, new Date(now()).toISOString(), summary.status, summary.fetched, summary.created, summary.updated,
        summary.unchanged, summary.deactivated, summary.rejected,
        summary.error ?? (summary.warnings.length ? summary.warnings.slice(0, 20).join('\n').slice(0, 4_000) : null)],
    );
  };

  let result;
  try {
    logger.info({ source: source.id, city: city.id, runId }, 'import started');
    result = await adapter.fetchCity(city, { logger, nowMs: now(), signal: options.signal });
  } catch (error) {
    summary.error = error instanceof Error ? error.message : String(error);
    await finish();
    await db.query(
      `UPDATE data_sources SET connection = 'error', last_error_at = $2, last_error = $3, updated_at = now() WHERE id = $1`,
      [source.id, new Date(now()).toISOString(), summary.error.slice(0, 1_000)],
    );
    logger.error({ source: source.id, city: city.id, runId, error: summary.error }, 'import failed — existing data kept, it will age out');
    return summary;
  }

  summary.fetched = result.records.length;
  summary.rejected = result.rejected.length;
  summary.warnings.push(...result.warnings);
  for (const rejected of result.rejected.slice(0, 20)) {
    summary.warnings.push(`rejected ${rejected.externalId ?? '(no id)'}: ${rejected.reason}`);
  }

  const fetchedAt = new Date(now()).toISOString();
  const affected = new Set<string>();
  const batchSize = options.batchSize ?? 200;
  for (let start = 0; start < result.records.length; start += batchSize) {
    const batch = result.records.slice(start, start + batchSize);
    await db.transaction(async (tx) => {
      for (const record of batch) {
        const { action, parkingId } = await upsertRecord(tx, record, source, city.id, runId, fetchedAt);
        if (action === 'created') summary.created += 1;
        else if (action === 'unchanged') summary.unchanged += 1;
        else summary.updated += 1;
        if (action !== 'unchanged') {
          affected.add(parkingId);
          await refreshParkingAttributes(tx, parkingId);
        }
      }
    });
  }

  // Deactivate records that disappeared — only after a complete, plausible run.
  const previous = await db.query<{ active: number }>(
    `SELECT count(*)::int AS active FROM parking_source_records r JOIN parkings p ON p.id = r.parking_id
      WHERE r.source_id = $1 AND p.city_id = $2 AND r.active AND r.last_import_run_id IS DISTINCT FROM $3`,
    [source.id, city.id, runId],
  );
  const missing = Number(previous.rows[0]?.active ?? 0);
  const previousTotal = missing + summary.unchanged + summary.updated;
  const suspicious = previousTotal >= SUSPICIOUS_DROP_MIN_PREVIOUS
    && result.records.length < previousTotal * SUSPICIOUS_DROP_RATIO;

  if (!result.complete) {
    summary.status = 'partial';
    summary.warnings.push('Incomplete fetch — missing records were NOT deactivated.');
  } else if (suspicious) {
    summary.status = 'partial';
    summary.warnings.push(`Suspicious drop (${result.records.length} records vs ~${previousTotal} before) — missing records were NOT deactivated.`);
  } else {
    const deactivated = await db.query<{ parking_id: string }>(
      `UPDATE parking_source_records r SET active = false
         FROM parkings p
        WHERE p.id = r.parking_id AND r.source_id = $1 AND p.city_id = $2 AND r.active
          AND r.last_import_run_id IS DISTINCT FROM $3
        RETURNING r.parking_id`,
      [source.id, city.id, runId],
    );
    summary.deactivated = deactivated.rowCount;
    for (const row of deactivated.rows) {
      affected.add(row.parking_id);
      await refreshParkingAttributes(db, row.parking_id);
    }
    summary.status = 'success';
  }

  const resolved = await resolveMany(db, affected, {
    nowMs: now(), actor: `import:${source.id}`, reason: `Import run ${runId} from ${source.name}.`,
  });
  summary.resolved = resolved.resolved;
  summary.statusChanges = resolved.changed;

  await finish();
  await db.query(
    `UPDATE data_sources SET connection = 'connected', last_success_at = $2,
       last_error = $3, last_error_at = CASE WHEN $3::text IS NULL THEN last_error_at ELSE $2 END, updated_at = now()
     WHERE id = $1`,
    [source.id, new Date(now()).toISOString(), summary.status === 'partial' ? summary.warnings.slice(-1)[0] ?? null : null],
  );
  logger.info({
    source: source.id, city: city.id, runId, status: summary.status,
    fetched: summary.fetched, created: summary.created, updated: summary.updated,
    unchanged: summary.unchanged, deactivated: summary.deactivated, rejected: summary.rejected,
  }, 'import finished');
  return summary;
}

import { EMPTY_FEE_RULE, Observation, ResolvedFeeInfo, SourceClaim, SourceKind } from '../../../shared/parking/model';
import { PendingReportSignal, resolveFeeStatus } from '../../../shared/parking/resolver';
import { ReportedStatus } from '../../../shared/api/contract';
import { Db, fromJson, toIso } from '../db/db';
import { MODERATION_SOURCE, USER_REPORT_SOURCE } from '../sources/registry';

// ─── Status resolution against the database ──────────────────────────────────
// Loads every observation for a parking (source records, approved reports,
// active moderator decision, pending dispute counts), runs the shared resolver
// and writes the result + an audit history row when it changed.

const DAY_MS = 86_400_000;
export const PENDING_DISPUTE_WINDOW_DAYS = 30;

interface SourceRecordRow {
  external_id:      string;
  claim:            unknown;
  source_url:       string | null;
  observed_at:      unknown;
  surveyed_at:      unknown;
  fetched_at:       unknown;
  active:           boolean;
  source_id:        string;
  kind:             SourceKind;
  name:             string;
  license:          string | null;
  attribution:      string | null;
  reliability:      number;
  refresh_ttl_days: number;
  confirm_ttl_days: number | null;
}

export function claimForReport(status: ReportedStatus): SourceClaim {
  const base: SourceClaim = {
    claim: 'unknown',
    feeRule: { ...EMPTY_FEE_RULE },
    maxStay: null,
    access: 'unknown',
    openingHours: null,
    requiresDisc: false,
    capacity: null,
    priceText: null,
    evidence: [],
  };
  switch (status) {
    case 'free':
      return { ...base, claim: 'free', feeRule: { ...EMPTY_FEE_RULE, base: 'free' }, evidence: ['User report: free (signs checked on site)'] };
    case 'paid':
      return { ...base, claim: 'paid', feeRule: { ...EMPTY_FEE_RULE, base: 'paid' }, evidence: ['User report: paid (signs checked on site)'] };
    case 'conditional':
      return {
        ...base,
        claim: 'conditional',
        feeRule: { base: 'unknown', overrides: [], unresolvedVariation: true },
        evidence: ['User report: paid only at some times'],
      };
    case 'restricted':
      return { ...base, access: 'private', evidence: ['User report: access is restricted'] };
    case 'not_exist':
      return { ...base, access: 'no', evidence: ['User report: this parking no longer exists'] };
    default:
      return base;
  }
}

export async function loadObservations(db: Db, parkingId: string, nowMs: number): Promise<{
  observations: Observation[];
  pending: PendingReportSignal[];
}> {
  const records = await db.query<SourceRecordRow>(
    `SELECT r.external_id, r.claim, r.source_url, r.observed_at, r.surveyed_at, r.fetched_at, r.active,
            s.id AS source_id, s.kind, s.name, s.license, s.attribution, s.reliability,
            s.refresh_ttl_days, s.confirm_ttl_days
       FROM parking_source_records r
       JOIN data_sources s ON s.id = r.source_id
      WHERE r.parking_id = $1`,
    [parkingId],
  );
  const observations: Observation[] = records.rows.map((row) => ({
    sourceId: row.source_id,
    sourceKind: row.kind,
    sourceName: row.name,
    externalId: row.external_id,
    url: row.source_url,
    license: row.license,
    attribution: row.attribution,
    reliability: Number(row.reliability),
    data: fromJson<SourceClaim>(row.claim),
    observedAt: toIso(row.observed_at),
    fetchedAt: toIso(row.fetched_at) ?? new Date(0).toISOString(),
    surveyedAt: toIso(row.surveyed_at),
    active: row.active,
    refreshTtlDays: row.refresh_ttl_days,
    confirmTtlDays: row.confirm_ttl_days,
  }));

  const reportCutoff = new Date(nowMs - USER_REPORT_SOURCE.refreshTtlDays * DAY_MS).toISOString();
  const approved = await db.query<{
    id: string; reported_status: ReportedStatus; observed_at: unknown; moderated_at: unknown; reporter_hash: string;
  }>(
    `SELECT id, reported_status, observed_at, moderated_at, reporter_hash
       FROM user_reports
      WHERE parking_id = $1 AND status = 'approved' AND observed_at > $2`,
    [parkingId, reportCutoff],
  );
  for (const row of approved.rows) {
    const observedAt = toIso(row.observed_at);
    observations.push({
      sourceId: USER_REPORT_SOURCE.id,
      sourceKind: 'user_report',
      sourceName: USER_REPORT_SOURCE.name,
      externalId: row.id,
      url: null,
      license: null,
      attribution: USER_REPORT_SOURCE.attribution,
      reliability: USER_REPORT_SOURCE.reliability,
      data: claimForReport(row.reported_status),
      observedAt,
      fetchedAt: toIso(row.moderated_at) ?? observedAt ?? new Date(nowMs).toISOString(),
      surveyedAt: observedAt,
      active: true,
      refreshTtlDays: USER_REPORT_SOURCE.refreshTtlDays,
      confirmTtlDays: USER_REPORT_SOURCE.confirmTtlDays,
      reporterKey: row.reporter_hash,
    });
  }

  const decision = await db.query<{ id: string; claim: unknown; reason: string; decided_at: unknown }>(
    `SELECT id, claim, reason, decided_at
       FROM moderation_decisions
      WHERE parking_id = $1 AND superseded_at IS NULL AND (expires_at IS NULL OR expires_at > $2)
      ORDER BY decided_at DESC
      LIMIT 1`,
    [parkingId, new Date(nowMs).toISOString()],
  );
  for (const row of decision.rows) {
    const decidedAt = toIso(row.decided_at) ?? new Date(nowMs).toISOString();
    const claim = fromJson<SourceClaim>(row.claim);
    observations.push({
      sourceId: MODERATION_SOURCE.id,
      sourceKind: 'moderator',
      sourceName: MODERATION_SOURCE.name,
      externalId: row.id,
      url: null,
      license: null,
      attribution: MODERATION_SOURCE.attribution,
      reliability: MODERATION_SOURCE.reliability,
      data: { ...claim, evidence: [...claim.evidence, `Moderator: ${row.reason}`] },
      observedAt: decidedAt,
      fetchedAt: decidedAt,
      surveyedAt: decidedAt,
      active: true,
      refreshTtlDays: MODERATION_SOURCE.refreshTtlDays,
      confirmTtlDays: MODERATION_SOURCE.confirmTtlDays,
    });
  }

  const pendingCutoff = new Date(nowMs - PENDING_DISPUTE_WINDOW_DAYS * DAY_MS).toISOString();
  const pendingRows = await db.query<{ reported_status: 'free' | 'paid' | 'conditional'; reporters: number }>(
    `SELECT reported_status, count(DISTINCT reporter_hash)::int AS reporters
       FROM user_reports
      WHERE parking_id = $1 AND status = 'pending' AND created_at > $2
        AND reported_status IN ('free', 'paid', 'conditional')
      GROUP BY reported_status`,
    [parkingId, pendingCutoff],
  );
  const pending = pendingRows.rows.map((row) => ({ claim: row.reported_status, distinctReporters: Number(row.reporters) }));

  return { observations, pending };
}

export interface ResolveOutcome {
  parkingId: string;
  info:      ResolvedFeeInfo;
  changed:   boolean;
}

export async function resolveParking(
  db: Db,
  parkingId: string,
  options: { nowMs: number; actor: string; reason: string },
): Promise<ResolveOutcome> {
  return db.transaction(async (tx) => {
    const current = await tx.query<{ fee_status: string; confidence: number; resolved_at: unknown }>(
      'SELECT fee_status, confidence, resolved_at FROM parkings WHERE id = $1 FOR UPDATE',
      [parkingId],
    );
    if (current.rows.length === 0) throw new Error(`Parking ${parkingId} not found`);
    const before = current.rows[0];

    const { observations, pending } = await loadObservations(tx, parkingId, options.nowMs);
    const info = resolveFeeStatus(observations, pending, { nowMs: options.nowMs });

    await tx.query(
      `UPDATE parkings SET
         fee_status = $2, confidence = $3, verified = $4, fee_info = $5::jsonb, access = $6,
         capacity = $7, max_stay_minutes = $8, last_verified_at = $9, last_source_update_at = $10,
         valid_until = $11, stale = $12,
         moderation_status = CASE
           WHEN $2 = 'needs_review' THEN 'needs_review'
           WHEN moderation_status = 'needs_review' THEN 'reviewed'
           ELSE moderation_status END,
         resolved_at = $13, updated_at = now()
       WHERE id = $1`,
      [
        parkingId, info.status, info.confidence, info.verified, JSON.stringify(info), info.access,
        info.capacity, info.maxStay?.minutes ?? null, info.lastVerifiedAt, info.lastUpdatedAt,
        info.validUntil, info.stale, new Date(options.nowMs).toISOString(),
      ],
    );

    const statusChanged = before.fee_status !== info.status;
    const confidenceChanged = Math.abs(Number(before.confidence) - info.confidence) >= 0.05;
    const firstResolution = before.resolved_at === null;
    const changed = statusChanged || confidenceChanged || firstResolution;
    if (changed) {
      await tx.query(
        `INSERT INTO parking_status_history (parking_id, changed_at, old_status, new_status, old_confidence, new_confidence, reason, actor)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          parkingId, new Date(options.nowMs).toISOString(),
          firstResolution ? null : before.fee_status, info.status,
          firstResolution ? null : Number(before.confidence), info.confidence,
          [options.reason, ...info.reasons.slice(0, 2), ...info.conflicts.slice(0, 2)].join(' ').slice(0, 1_000),
          options.actor,
        ],
      );
    }
    return { parkingId, info, changed };
  });
}

export async function resolveMany(
  db: Db,
  parkingIds: Iterable<string>,
  options: { nowMs: number; actor: string; reason: string },
): Promise<{ resolved: number; changed: number }> {
  let resolved = 0;
  let changed = 0;
  for (const id of parkingIds) {
    const outcome = await resolveParking(db, id, options);
    resolved += 1;
    if (outcome.changed) changed += 1;
  }
  return { resolved, changed };
}

/** Re-resolve records whose validity window has passed (sources aged out). */
export async function resolveExpired(db: Db, nowMs: number, limit = 500): Promise<{ resolved: number; changed: number }> {
  const rows = await db.query<{ id: string }>(
    `SELECT id FROM parkings
      WHERE resolved_at IS NULL OR (valid_until IS NOT NULL AND valid_until < $1 AND resolved_at < valid_until)
      ORDER BY valid_until NULLS FIRST
      LIMIT $2`,
    [new Date(nowMs).toISOString(), limit],
  );
  return resolveMany(db, rows.rows.map((row) => row.id), { nowMs, actor: 'system:expiry', reason: 'Validity window elapsed.' });
}

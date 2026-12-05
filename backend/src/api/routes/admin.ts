import { timingSafeEqual } from 'node:crypto';
import { FastifyInstance, FastifyRequest } from 'fastify';
import { EMPTY_FEE_RULE, SourceClaim } from '../../../../shared/parking/model';
import { claimFromRule } from '../../../../shared/parking/osmClassifier';
import { toIso } from '../../db/db';
import { resolveParking } from '../../services/resolveService';
import { ApiDeps, HttpProblem, notFound } from '../server';
import { IdParams, ListQuery, ParkingDecisionBody, ReportDecisionBody } from '../schemas';

// ─── Moderation API (Bearer ADMIN_TOKEN) ──────────────────────────────────────

function authorise(request: FastifyRequest, token: string | undefined): string {
  if (!token) throw new HttpProblem(503, 'moderation_disabled', 'Moderation is disabled (ADMIN_TOKEN not set).');
  const header = request.headers.authorization ?? '';
  const supplied = header.startsWith('Bearer ') ? header.slice(7) : '';
  const a = Buffer.from(supplied);
  const b = Buffer.from(token);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new HttpProblem(401, 'unauthorized', 'Missing or invalid admin token.');
  }
  // Moderator identity for the audit trail (a label, not an account system).
  const label = request.headers['x-moderator'];
  return typeof label === 'string' && /^[A-Za-z0-9._-]{1,40}$/.test(label) ? label : 'admin';
}

export function registerAdminRoutes(app: FastifyInstance, deps: ApiDeps): void {
  app.get('/admin/reports', async (request) => {
    authorise(request, deps.config.ADMIN_TOKEN);
    const query = ListQuery.parse(request.query);
    const rows = await deps.db.query<{
      id: string; parking_id: string; reported_status: string; comment: string | null; observed_at: unknown;
      created_at: unknown; status: string; parking_name: string | null; fee_status: string;
    }>(
      `SELECT r.id, r.parking_id, r.reported_status, r.comment, r.observed_at, r.created_at, r.status,
              p.name AS parking_name, p.fee_status
         FROM user_reports r JOIN parkings p ON p.id = r.parking_id
        WHERE r.status = $1
        ORDER BY r.created_at ASC
        LIMIT $2`,
      [query.status, query.limit],
    );
    return {
      items: rows.rows.map((row) => ({
        id: row.id,
        parkingId: row.parking_id,
        parkingName: row.parking_name,
        currentStatus: row.fee_status,
        reportedStatus: row.reported_status,
        comment: row.comment,
        observedAt: toIso(row.observed_at),
        createdAt: toIso(row.created_at),
        status: row.status,
      })),
    };
  });

  app.post('/admin/reports/:id/decision', async (request) => {
    const moderator = authorise(request, deps.config.ADMIN_TOKEN);
    const params = IdParams.safeParse(request.params);
    if (!params.success) throw notFound('Report not found');
    const body = ReportDecisionBody.parse(request.body);
    const nowMs = deps.now();
    const updated = await deps.db.query<{ parking_id: string }>(
      `UPDATE user_reports SET status = $2, moderated_by = $3, moderated_at = $4, moderation_note = $5
        WHERE id = $1 AND status = 'pending' RETURNING parking_id`,
      [params.data.id, body.decision === 'approve' ? 'approved' : 'rejected', moderator,
        new Date(nowMs).toISOString(), body.note ?? null],
    );
    if (updated.rowCount === 0) throw notFound('Pending report not found');
    // An approved report becomes an observation — it may confirm, or it may
    // conflict with other sources (→ needs_review). It never simply overwrites.
    const outcome = await resolveParking(deps.db, updated.rows[0].parking_id, {
      nowMs, actor: `moderator:${moderator}`, reason: `Report ${body.decision === 'approve' ? 'approved' : 'rejected'}.`,
    });
    return { reportId: params.data.id, parkingId: outcome.parkingId, status: outcome.info.status, confidence: outcome.info.confidence };
  });

  app.get('/admin/parkings/needs-review', async (request) => {
    authorise(request, deps.config.ADMIN_TOKEN);
    const query = ListQuery.parse(request.query);
    const rows = await deps.db.query<{ id: string; name: string | null; fee_info: unknown; updated_at: unknown }>(
      `SELECT id, name, fee_info, updated_at FROM parkings
        WHERE moderation_status = 'needs_review' ORDER BY updated_at ASC LIMIT $1`,
      [query.limit],
    );
    return { items: rows.rows.map((row) => ({ id: row.id, name: row.name, feeInfo: row.fee_info, updatedAt: toIso(row.updated_at) })) };
  });

  app.post('/admin/parkings/:id/decision', async (request) => {
    const moderator = authorise(request, deps.config.ADMIN_TOKEN);
    const params = IdParams.safeParse(request.params);
    if (!params.success) throw notFound('Parking not found');
    const body = ParkingDecisionBody.parse(request.body);
    const nowMs = deps.now();

    const feeRule = body.feeRule
      ? { ...body.feeRule, unresolvedVariation: false }
      : { ...EMPTY_FEE_RULE, base: body.claim === 'conditional' ? 'unknown' as const : body.claim };
    const claim: SourceClaim = {
      claim: body.claim === 'conditional' ? claimFromRule(feeRule) : body.claim,
      feeRule,
      maxStay: body.maxStayMinutes ? { minutes: body.maxStayMinutes, conditional: [], unparsed: null } : null,
      access: body.access ?? 'unknown',
      openingHours: null,
      requiresDisc: false,
      capacity: null,
      priceText: null,
      evidence: ['Moderator decision after checking signs / official information'],
    };

    const result = await deps.db.transaction(async (tx) => {
      const exists = await tx.query('SELECT 1 FROM parkings WHERE id = $1', [params.data.id]);
      if (exists.rowCount === 0) throw notFound('Parking not found');
      await tx.query(
        'UPDATE moderation_decisions SET superseded_at = $2 WHERE parking_id = $1 AND superseded_at IS NULL',
        [params.data.id, new Date(nowMs).toISOString()],
      );
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO moderation_decisions (parking_id, claim, reason, decided_by, decided_at, expires_at)
         VALUES ($1, $2::jsonb, $3, $4, $5, $6) RETURNING id`,
        [params.data.id, JSON.stringify(claim), body.reason, moderator, new Date(nowMs).toISOString(),
          body.expiresInDays ? new Date(nowMs + body.expiresInDays * 86_400_000).toISOString() : null],
      );
      return inserted.rows[0].id;
    });
    const outcome = await resolveParking(deps.db, params.data.id, {
      nowMs, actor: `moderator:${moderator}`, reason: `Moderator decision: ${body.reason}`,
    });
    return { decisionId: result, parkingId: params.data.id, status: outcome.info.status, confidence: outcome.info.confidence };
  });
}

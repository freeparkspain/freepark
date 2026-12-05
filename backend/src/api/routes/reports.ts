import { createHmac } from 'node:crypto';
import { FastifyInstance } from 'fastify';
import { API_LIMITS, ReportResponse } from '../../../../shared/api/contract';
import { resolveParking } from '../../services/resolveService';
import { ApiDeps, HttpProblem, badRequest, notFound } from '../server';
import { ReportBody } from '../schemas';

const HOUR_MS = 3_600_000;

export function hashInstallId(installId: string, salt: string): string {
  return createHmac('sha256', salt).update(installId).digest('hex');
}

export function registerReportRoutes(app: FastifyInstance, deps: ApiDeps): void {
  app.post('/parking/reports', {
    config: { rateLimit: { max: deps.config.REPORTS_PER_IP_PER_HOUR, timeWindow: '1 hour' } },
  }, async (request, reply): Promise<ReportResponse> => {
    const body = ReportBody.parse(request.body);
    const nowMs = deps.now();
    const observedMs = body.observedAt ? Date.parse(body.observedAt) : nowMs;
    if (observedMs > nowMs + 5 * 60_000) throw badRequest('observedAt cannot be in the future');
    if (observedMs < nowMs - API_LIMITS.maxReportAgeDays * 86_400_000) {
      throw badRequest(`observedAt must be within the last ${API_LIMITS.maxReportAgeDays} days`);
    }

    const exists = await deps.db.query('SELECT 1 FROM parkings WHERE id = $1', [body.parkingId]);
    if (exists.rowCount === 0) throw notFound('Parking not found');

    const reporterHash = hashInstallId(body.installId, deps.config.reportHashSalt);
    const recent = await deps.db.query<{ total: number }>(
      'SELECT count(*)::int AS total FROM user_reports WHERE reporter_hash = $1 AND created_at > $2',
      [reporterHash, new Date(nowMs - HOUR_MS).toISOString()],
    );
    const duplicate = await deps.db.query(
      'SELECT 1 FROM user_reports WHERE reporter_hash = $1 AND parking_id = $2 AND created_at > $3 LIMIT 1',
      [reporterHash, body.parkingId, new Date(nowMs - 24 * HOUR_MS).toISOString()],
    );
    if (duplicate.rowCount > 0) {
      throw new HttpProblem(409, 'duplicate_report', 'You already reported this parking in the last 24 hours.');
    }
    if (Number(recent.rows[0]?.total ?? 0) >= deps.config.REPORTS_PER_HOUR) {
      throw new HttpProblem(429, 'too_many_reports', 'Too many reports — please try again later.');
    }

    const inserted = await deps.db.query<{ id: string }>(
      `INSERT INTO user_reports (parking_id, reported_status, comment, observed_at, reporter_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [body.parkingId, body.reportedStatus, body.comment && body.comment.length > 0 ? body.comment : null,
        new Date(observedMs).toISOString(), reporterHash, new Date(nowMs).toISOString()],
    );
    // Pending reports never change the claim — but several independent ones
    // can flag the parking as needing review.
    await resolveParking(deps.db, body.parkingId, { nowMs, actor: 'report:pending', reason: 'New user report received.' });

    reply.code(202);
    return {
      id: inserted.rows[0].id,
      status: 'pending',
      message: 'Thanks! Your report will be checked by a moderator before it changes anything.',
    };
  });
}

import { FastifyInstance } from 'fastify';
import {
  API_LIMITS,
  API_VERSION,
  ParkingDetailResponse,
  ParkingDto,
  ParkingListResponse,
  StatusHistoryEntryDto,
} from '../../../../shared/api/contract';
import { GeoPoint, cumulativePathDistances, distanceMeters, projectOntoPath } from '../../../../shared/geo';
import { decodePolylineStrict } from '../../../../shared/polyline';
import { FeeFilter } from '../../../../shared/parking/eligibility';
import { estimateDriveSeconds, rankCandidates, RankingInput } from '../../../../shared/parking/ranking';
import { toIso } from '../../db/db';
import { ApiDeps, badRequest, notFound } from '../server';
import { attributionFor, evaluateDto, rowToDto } from '../parkingDto';
import { ParkingRow, queryBbox, queryById, queryCorridor, queryNearby } from '../parkingQueries';
import { AlongRouteBody, BboxQuery, IdParams, NearbyQuery } from '../schemas';

const DEFAULT_CITY_SPEED_MPS = 8.3; // ~30 km/h when the route duration is unknown
const MAX_ARRIVAL_AHEAD_MS = 7 * 86_400_000;
const MAX_ARRIVAL_BEHIND_MS = 3_600_000;
const ROUTED_REFINEMENT_LIMIT = 25;

function resolveArrival(raw: string | undefined, nowMs: number): number {
  if (!raw) return nowMs;
  const ms = Date.parse(raw);
  if (ms < nowMs - MAX_ARRIVAL_BEHIND_MS || ms > nowMs + MAX_ARRIVAL_AHEAD_MS) {
    throw badRequest('arrival must be within the next 7 days');
  }
  return ms;
}

function listResponse(
  items: ParkingDto[],
  arrivalMs: number,
  filter: FeeFilter,
  includeUnverifiedFree: boolean,
  truncated: boolean,
  nowMs: number,
): ParkingListResponse {
  return {
    apiVersion: API_VERSION,
    generatedAt: new Date(nowMs).toISOString(),
    arrivalTime: new Date(arrivalMs).toISOString(),
    filter,
    includeUnverifiedFree,
    count: items.length,
    truncated,
    items,
    attribution: attributionFor(items),
  };
}

function evaluateRows(
  rows: ParkingRow[],
  arrivalMs: number,
  filter: FeeFilter,
  includeUnverifiedFree: boolean,
  minStay: number,
  nowMs: number,
): ParkingDto[] {
  const result: ParkingDto[] = [];
  for (const row of rows) {
    const dto = rowToDto(row);
    if (evaluateDto(dto, arrivalMs, { filter, includeUnverifiedFree }, minStay, nowMs)) {
      dto.why = dto.evaluation?.reasons.slice(0, 3) ?? [];
      result.push(dto);
    }
  }
  return result;
}

export function registerParkingRoutes(app: FastifyInstance, deps: ApiDeps): void {
  app.get('/parking/nearby', async (request) => {
    const query = NearbyQuery.parse(request.query);
    const nowMs = deps.now();
    const arrivalMs = resolveArrival(query.arrival, nowMs);
    const cap = Math.min(1_000, query.limit * 4);
    const rows = await queryNearby(deps.db, { latitude: query.lat, longitude: query.lon }, query.radius,
      { filter: query.filter, includeRestricted: query.includeRestricted, includeCustomers: query.includeCustomers }, cap);
    const items = evaluateRows(rows, arrivalMs, query.filter, query.includeUnverified, query.minStay, nowMs);
    for (const item of items) item.why.unshift(`${item.distanceMeters ?? '?'} m from the requested point`);
    return listResponse(items.slice(0, query.limit), arrivalMs, query.filter, query.includeUnverified,
      rows.length >= cap || items.length > query.limit, nowMs);
  });

  app.get('/parking/search', async (request) => {
    const query = BboxQuery.parse(request.query);
    const nowMs = deps.now();
    const arrivalMs = resolveArrival(query.arrival, nowMs);
    const cap = Math.min(1_000, query.limit * 4);
    const rows = await queryBbox(deps.db, query,
      { filter: query.filter, includeRestricted: query.includeRestricted, includeCustomers: query.includeCustomers }, cap);
    const items = evaluateRows(rows, arrivalMs, query.filter, query.includeUnverified, query.minStay, nowMs);
    return listResponse(items.slice(0, query.limit), arrivalMs, query.filter, query.includeUnverified,
      rows.length >= cap || items.length > query.limit, nowMs);
  });

  app.post('/parking/along-route', async (request) => {
    const body = AlongRouteBody.parse(request.body);
    const nowMs = deps.now();
    const departureMs = resolveArrival(body.departureTime, nowMs);

    const route: GeoPoint[] | null = body.route.polyline6 !== undefined
      ? decodePolylineStrict(body.route.polyline6, 6, API_LIMITS.maxRoutePoints)
      : body.route.coordinates ?? null;
    if (!route || route.length < 2) throw badRequest('route geometry is invalid');
    const cumulative = cumulativePathDistances(route);
    const routeLength = cumulative[cumulative.length - 1];
    if (routeLength > API_LIMITS.maxRouteLengthMeters) throw badRequest('route is too long');
    const destination = body.destination ?? route[route.length - 1];
    const routeSpeed = body.routeDurationSeconds && body.routeDurationSeconds > 0
      ? Math.max(2, routeLength / body.routeDurationSeconds)
      : DEFAULT_CITY_SPEED_MPS;
    const baselineSeconds = body.routeDurationSeconds ?? routeLength / routeSpeed;

    const cap = Math.min(1_000, body.limit * 20);
    const rows = await queryCorridor(deps.db, route, body.corridorMeters, destination,
      body.destinationRadiusMeters, { filter: body.filter, includeRestricted: body.includeRestricted }, cap);

    interface Candidate extends RankingInput { dto: ParkingDto; target: GeoPoint; along: number; offset: number }
    const candidates: Candidate[] = [];
    for (const row of rows) {
      const dto = rowToDto(row);
      const target = dto.entrance?.position ?? dto.position;
      const projection = projectOntoPath(target, route, cumulative);
      if (!projection) continue;
      const walkMeters = distanceMeters(dto.position, destination);
      if (walkMeters > body.maxWalkMeters) continue;
      const driveSeconds = estimateDriveSeconds({
        alongRouteMetersAhead: projection.alongMeters,
        offsetMeters: projection.offsetMeters,
        routeSpeedMps: routeSpeed,
      });
      candidates.push({
        id: dto.id, dto, target, along: projection.alongMeters, offset: projection.offsetMeters,
        status: dto.fee.status, verdict: 'uncertain', verified: false, confidence: dto.fee.confidence,
        driveSeconds, driveSecondsKind: 'estimated', walkMeters,
      });
    }

    const evaluate = (candidate: Candidate): boolean => {
      const matches = evaluateDto(candidate.dto, departureMs + candidate.driveSeconds * 1_000,
        { filter: body.filter, includeUnverifiedFree: body.includeUnverifiedFree }, body.minStayMinutes, nowMs);
      candidate.verdict = candidate.dto.evaluation?.verdict ?? 'uncertain';
      candidate.verified = candidate.dto.evaluation?.verified ?? false;
      return matches;
    };
    let eligible = candidates.filter(evaluate);

    // Replace geometric estimates with real driving times for the best few.
    let routingNote: string | null = null;
    if (deps.valhalla && eligible.length > 0) {
      const top = rankCandidates(eligible, baselineSeconds).slice(0, ROUTED_REFINEMENT_LIMIT).map((r) => r.candidate);
      try {
        const times = await deps.valhalla.drivingTimes(route[0], top.map((c) => c.target));
        top.forEach((candidate, index) => {
          const time = times[index];
          if (time !== null && time !== undefined) {
            candidate.driveSeconds = time;
            candidate.driveSecondsKind = 'routed';
          }
        });
        eligible = eligible.filter(evaluate);
      } catch (error) {
        routingNote = 'Driving times are estimated (routing service unavailable).';
        request.log.warn({ error: error instanceof Error ? error.message : String(error) }, 'valhalla matrix failed');
      }
    }

    const ranked = rankCandidates(eligible, baselineSeconds).slice(0, body.limit);
    const items = ranked.map(({ candidate, explanation, detourSeconds }) => {
      const { dto } = candidate;
      dto.distanceMeters = Math.round(candidate.offset);
      dto.route = {
        alongRouteMeters: Math.round(candidate.along),
        offsetMeters: Math.round(candidate.offset),
        driveSeconds: Math.round(candidate.driveSeconds),
        driveSecondsKind: candidate.driveSecondsKind,
        detourSeconds: Math.round(detourSeconds),
        walkMetersToDestination: Math.round(candidate.walkMeters),
      };
      dto.why = [
        candidate.offset <= body.corridorMeters
          ? `${Math.round(candidate.offset)} m from your route`
          : `${Math.round(candidate.walkMeters)} m from your destination`,
        ...explanation,
        ...(dto.evaluation?.reasons.slice(0, 2) ?? []),
        ...(routingNote ? [routingNote] : []),
      ];
      return dto;
    });
    return listResponse(items, departureMs, body.filter, body.includeUnverifiedFree, rows.length >= cap, nowMs);
  });

  app.get('/parking/:id', async (request): Promise<ParkingDetailResponse> => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) throw notFound('Parking not found');
    const row = await queryById(deps.db, params.data.id);
    if (!row) throw notFound('Parking not found');
    const nowMs = deps.now();
    const dto = rowToDto(row);
    evaluateDto(dto, nowMs, { filter: 'all', includeUnverifiedFree: true }, 60, nowMs);
    dto.why = dto.fee.reasons;
    const history = await deps.db.query<{
      changed_at: unknown; old_status: string | null; new_status: string; old_confidence: number | null;
      new_confidence: number; reason: string; actor: string;
    }>(
      `SELECT changed_at, old_status, new_status, old_confidence, new_confidence, reason, actor
         FROM parking_status_history WHERE parking_id = $1 ORDER BY changed_at DESC, id DESC LIMIT 20`,
      [params.data.id],
    );
    const entries: StatusHistoryEntryDto[] = history.rows.map((entry) => ({
      changedAt: toIso(entry.changed_at) ?? new Date(0).toISOString(),
      oldStatus: entry.old_status,
      newStatus: entry.new_status,
      oldConfidence: entry.old_confidence === null ? null : Number(entry.old_confidence),
      newConfidence: Number(entry.new_confidence),
      reason: entry.reason,
      // Public history never exposes moderator identities.
      actor: entry.actor.startsWith('moderator:') ? 'moderator' : entry.actor,
    }));
    return { apiVersion: API_VERSION, parking: dto, history: entries, attribution: attributionFor([dto]) };
  });
}

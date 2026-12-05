import Fastify, { FastifyInstance, LogController } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import { API_VERSION, ApiErrorBody, HealthResponse, SourceStatusDto } from '../../../shared/api/contract';
import { AppConfig } from '../config';
import { Db, toIso } from '../db/db';
import { ValhallaClient } from '../routing/valhallaClient';
import { registerAdminRoutes } from './routes/admin';
import { registerParkingRoutes } from './routes/parking';
import { registerReportRoutes } from './routes/reports';

export interface ApiDeps {
  db:       Db;
  config:   AppConfig;
  valhalla: ValhallaClient | null;
  now:      () => number;
}

export class HttpProblem extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
    this.name = 'HttpProblem';
  }
}

export const badRequest = (message: string, details?: unknown) => new HttpProblem(400, 'bad_request', message, details);
export const notFound = (message: string) => new HttpProblem(404, 'not_found', message);

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function listSourceStatus(db: Db): Promise<SourceStatusDto[]> {
  const rows = await db.query<{
    id: string; name: string; kind: string; license: string | null; attribution: string | null; url: string | null;
    enabled: boolean; connection: SourceStatusDto['connection']; note: string | null; last_success_at: unknown; last_error_at: unknown;
  }>('SELECT id, name, kind, license, attribution, url, enabled, connection, note, last_success_at, last_error_at FROM data_sources ORDER BY id');
  return rows.rows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    license: row.license,
    attribution: row.attribution,
    url: row.url,
    enabled: row.enabled,
    connection: row.connection,
    note: row.note,
    lastSuccessAt: toIso(row.last_success_at),
    lastErrorAt: toIso(row.last_error_at),
  }));
}

export async function buildServer(deps: ApiDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: deps.config.LOG_LEVEL === 'silent'
      ? false
      : { level: deps.config.LOG_LEVEL, redact: ['req.headers.authorization'] },
    // Default request logs include the full URL — i.e. users' coordinates.
    // We log route templates only (see onResponse below).
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: deps.config.BODY_LIMIT_BYTES,
    trustProxy: deps.config.TRUST_PROXY,
  });

  await app.register(rateLimit, {
    global: true,
    max: deps.config.RATE_LIMIT_PER_MINUTE,
    timeWindow: '1 minute',
    errorResponseBuilder: (_request, context) => ({
      statusCode: 429,
      error: 'rate_limited',
      message: `Too many requests — retry in ${Math.ceil(context.ttl / 1000)} s.`,
    }),
  });

  app.addHook('onResponse', async (request, reply) => {
    request.log.info({
      method: request.method,
      route: request.routeOptions.url ?? 'unknown',
      status: reply.statusCode,
      ms: Math.round(reply.elapsedTime),
    }, 'request');
  });

  app.setErrorHandler((error, request, reply) => {
    let status = 500;
    let body: ApiErrorBody = { error: 'internal_error', message: 'Something went wrong.' };
    if (error instanceof ZodError) {
      status = 400;
      body = {
        error: 'bad_request',
        message: error.issues.map((issue) => `${issue.path.join('.') || 'request'}: ${issue.message}`).join('; '),
      };
    } else if (error instanceof HttpProblem) {
      status = error.statusCode;
      body = { error: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) };
    } else if (typeof (error as { statusCode?: unknown }).statusCode === 'number' && (error as { statusCode: number }).statusCode < 500) {
      status = (error as { statusCode: number }).statusCode;
      body = { error: status === 429 ? 'rate_limited' : 'bad_request', message: (error as Error).message };
    } else {
      request.log.error({ err: error }, 'unhandled error');
    }
    reply.code(status).send(body);
  });

  app.setNotFoundHandler((_request, reply) => {
    reply.code(404).send({ error: 'not_found', message: 'Route not found.' } satisfies ApiErrorBody);
  });

  let routingCache: { at: number; value: HealthResponse['routing'] } | null = null;

  app.get('/health', async (_request, reply): Promise<HealthResponse> => {
    let database: HealthResponse['database'] = { ok: true };
    try {
      await withTimeout(deps.db.query('SELECT 1'), 2_000);
    } catch (error) {
      database = { ok: false, error: error instanceof Error ? error.message : 'unavailable' };
    }

    let routing: HealthResponse['routing'] = { configured: false, ok: null };
    if (deps.valhalla) {
      const now = deps.now();
      if (routingCache && now - routingCache.at < 30_000) {
        routing = routingCache.value;
      } else {
        const probe = await deps.valhalla.status();
        routing = { configured: true, ok: probe.ok, ...(probe.error ? { error: probe.error } : {}) };
        routingCache = { at: now, value: routing };
      }
    }

    const sources = database.ok ? await listSourceStatus(deps.db).catch(() => []) : [];
    const status: HealthResponse['status'] = !database.ok ? 'down' : routing.ok === false ? 'degraded' : 'ok';
    if (status === 'down') reply.code(503);
    return { status, apiVersion: API_VERSION, time: new Date(deps.now()).toISOString(), database, routing, sources };
  });

  app.get('/sources', async () => ({ apiVersion: API_VERSION, sources: await listSourceStatus(deps.db) }));

  registerParkingRoutes(app, deps);
  registerReportRoutes(app, deps);
  registerAdminRoutes(app, deps);
  return app;
}

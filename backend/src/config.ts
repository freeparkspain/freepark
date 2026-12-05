import { randomBytes } from 'node:crypto';
import { z } from 'zod';

// ─── Configuration (environment only — no secrets in source) ──────────────────

const csv = z.string().transform((value) => value.split(',').map((item) => item.trim()).filter(Boolean));

const EnvSchema = z.object({
  NODE_ENV:            z.enum(['development', 'test', 'production']).default('development'),
  HOST:                z.string().default('0.0.0.0'),
  PORT:                z.coerce.number().int().min(1).max(65_535).default(3000),
  LOG_LEVEL:           z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL:        z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_POOL_MAX:   z.coerce.number().int().min(1).max(100).default(10),

  /** Self-hosted Valhalla base URL, e.g. http://valhalla:8002. Optional. */
  VALHALLA_URL:        z.string().url().optional(),
  VALHALLA_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),

  /** Overpass endpoints tried in order (failover, never parallel racing). */
  OVERPASS_URLS:       csv.default(['https://overpass-api.de/api/interpreter']),
  /** Overpass etiquette requires an identifying User-Agent with contact info. */
  OVERPASS_USER_AGENT: z.string().min(8).default('FreePark-importer/1.0 (no contact configured — set OVERPASS_USER_AGENT)'),
  OVERPASS_TILE_DEGREES: z.coerce.number().min(0.01).max(0.2).default(0.04),
  OVERPASS_DELAY_MS:   z.coerce.number().int().min(0).max(120_000).default(5_000),

  /** Bearer token for /admin moderation routes. Unset = moderation API disabled. */
  ADMIN_TOKEN:         z.string().min(24).optional(),
  /** HMAC key for hashing install ids in reports. Required in production. */
  REPORT_HASH_SALT:    z.string().min(16).optional(),

  RATE_LIMIT_PER_MINUTE:  z.coerce.number().int().min(1).max(10_000).default(120),
  /** Reports per install id per hour, and per client IP per hour. */
  REPORTS_PER_HOUR:       z.coerce.number().int().min(1).max(100).default(5),
  REPORTS_PER_IP_PER_HOUR: z.coerce.number().int().min(1).max(10_000).default(30),
  BODY_LIMIT_BYTES:       z.coerce.number().int().min(1_024).max(5_000_000).default(512_000),
  TRUST_PROXY:            z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),

  /** Worker cadence. */
  IMPORT_INTERVAL_HOURS:  z.coerce.number().min(1).max(24 * 30).default(24),
  RESOLVE_INTERVAL_MINUTES: z.coerce.number().min(1).max(24 * 60).default(15),
  /** Comma-separated source ids the worker imports (default: every connected source). */
  IMPORT_SOURCES:         csv.optional(),
  /** Optional JSON file declaring extra GeoJSON sources (see docs/DATA_SOURCES.md). */
  SOURCES_CONFIG_FILE:    z.string().optional(),
});

export type AppConfig = z.infer<typeof EnvSchema> & { reportHashSalt: string };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new Error(`Invalid configuration — ${problems}`);
  }
  const config = parsed.data;
  if (config.NODE_ENV === 'production' && !config.REPORT_HASH_SALT) {
    throw new Error('REPORT_HASH_SALT must be set in production (used to hash install ids).');
  }
  return {
    ...config,
    // Dev only: an ephemeral salt keeps reports working but de-duplication resets on restart.
    reportHashSalt: config.REPORT_HASH_SALT ?? randomBytes(32).toString('hex'),
  };
}

/** Never log secrets: a copy of the config with sensitive values masked. */
export function redactConfig(config: AppConfig): Record<string, unknown> {
  const masked: Record<string, unknown> = { ...config };
  for (const key of ['DATABASE_URL', 'ADMIN_TOKEN', 'REPORT_HASH_SALT', 'reportHashSalt']) {
    if (masked[key] !== undefined) masked[key] = '***';
  }
  return masked;
}

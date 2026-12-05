import { CITIES } from '../../../shared/cities';
import { loadConfig } from '../config';
import { bootstrapReferenceData } from '../db/bootstrap';
import { Db, createPgDb, toIso } from '../db/db';
import { migrate } from '../db/migrate';
import { runImport } from '../import/importRunner';
import { Logger } from '../sources/http';
import { SourceRegistry, buildRegistry } from '../sources/registry';
import { resolveExpired } from '../services/resolveService';

// ─── Background worker ────────────────────────────────────────────────────────
// • Imports each connected source per city when its last success is older than
//   IMPORT_INTERVAL_HOURS (never more often — public APIs are shared resources).
// • Every RESOLVE_INTERVAL_MINUTES re-resolves parkings whose validity window
//   passed, so stale data visibly ages instead of looking fresh forever.

/* eslint-disable no-console */
const logger: Logger = {
  debug: () => undefined,
  info: (obj, msg) => console.log(JSON.stringify({ level: 'info', msg, ...obj })),
  warn: (obj, msg) => console.warn(JSON.stringify({ level: 'warn', msg, ...obj })),
  error: (obj, msg) => console.error(JSON.stringify({ level: 'error', msg, ...obj })),
};

export async function importDueSources(
  db: Db,
  registry: SourceRegistry,
  intervalHours: number,
  only: string[] | undefined,
  nowMs: number,
  signal?: AbortSignal,
): Promise<number> {
  let runs = 0;
  for (const adapter of registry.adapters) {
    const { id, connection, cityIds } = adapter.descriptor;
    if (connection !== 'connected' || (only && !only.includes(id))) continue;
    for (const city of CITIES.filter((c) => cityIds.includes(c.id))) {
      const last = await db.query<{ started_at: unknown }>(
        `SELECT started_at FROM import_runs WHERE source_id = $1 AND city_id = $2 AND status IN ('success', 'partial')
          ORDER BY started_at DESC LIMIT 1`,
        [id, city.id],
      );
      const lastMs = last.rows[0] ? Date.parse(toIso(last.rows[0].started_at) ?? '') : Number.NEGATIVE_INFINITY;
      if (nowMs - lastMs < intervalHours * 3_600_000) continue;
      if (signal?.aborted) return runs;
      await runImport(db, adapter, city, { logger, signal });
      runs += 1;
    }
  }
  return runs;
}

async function main(): Promise<void> {
  const config = loadConfig();
  const db = createPgDb(config.DATABASE_URL, 4);
  const registry = buildRegistry(config);
  await migrate(db);
  await bootstrapReferenceData(db, registry.descriptors);

  const controller = new AbortController();
  let stopping = false;
  const stop = () => {
    stopping = true;
    controller.abort();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  const tickMs = config.RESOLVE_INTERVAL_MINUTES * 60_000;
  logger.info({ importIntervalHours: config.IMPORT_INTERVAL_HOURS, resolveIntervalMinutes: config.RESOLVE_INTERVAL_MINUTES }, 'worker started');
  while (!stopping) {
    try {
      await importDueSources(db, registry, config.IMPORT_INTERVAL_HOURS, config.IMPORT_SOURCES, Date.now(), controller.signal);
      const resolved = await resolveExpired(db, Date.now(), 2_000);
      if (resolved.resolved > 0) logger.info(resolved, 'expired statuses re-resolved');
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) {
        logger.error({ error: error instanceof Error ? error.message : String(error) }, 'worker cycle failed');
      }
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, tickMs);
      controller.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  }
  await db.close();
  logger.info({}, 'worker stopped');
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

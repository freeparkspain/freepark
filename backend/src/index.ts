import { buildServer } from './api/server';
import { loadConfig, redactConfig } from './config';
import { createPgDb } from './db/db';
import { createValhallaClient } from './routing/valhallaClient';

async function main(): Promise<void> {
  const config = loadConfig();
  const db = createPgDb(config.DATABASE_URL, config.DATABASE_POOL_MAX);
  const valhalla = config.VALHALLA_URL
    ? createValhallaClient(config.VALHALLA_URL, config.VALHALLA_TIMEOUT_MS)
    : null;
  const app = await buildServer({ db, config, valhalla, now: Date.now });
  app.log.info({ config: redactConfig(config) }, 'starting FreePark API');
  if (!config.REPORT_HASH_SALT) app.log.warn('REPORT_HASH_SALT not set — using an ephemeral salt (development only).');
  if (!config.ADMIN_TOKEN) app.log.warn('ADMIN_TOKEN not set — moderation endpoints are disabled.');
  if (!valhalla) app.log.warn('VALHALLA_URL not set — detours are estimated from route geometry.');

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    await db.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ host: config.HOST, port: config.PORT });
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

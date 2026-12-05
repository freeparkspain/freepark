import { loadConfig } from '../config';
import { bootstrapReferenceData } from '../db/bootstrap';
import { createPgDb } from '../db/db';
import { migrate } from '../db/migrate';
import { buildRegistry } from '../sources/registry';

/* eslint-disable no-console */
async function main(): Promise<void> {
  const config = loadConfig();
  const db = createPgDb(config.DATABASE_URL, 2);
  try {
    const ran = await migrate(db);
    console.log(ran.length ? `Applied migrations: ${ran.join(', ')}` : 'Schema is up to date.');
    await bootstrapReferenceData(db, buildRegistry(config).descriptors);
    console.log('Reference data (cities, sources) is up to date.');
  } finally {
    await db.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

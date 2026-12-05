import { loadConfig } from '../config';
import { createPgDb } from '../db/db';
import { resolveExpired, resolveMany } from '../services/resolveService';

// Usage: npm run resolve            — re-resolve expired / never-resolved parkings
//        npm run resolve -- --all   — re-resolve every parking (after rule changes)

/* eslint-disable no-console */
async function main(): Promise<void> {
  const config = loadConfig();
  const db = createPgDb(config.DATABASE_URL, 2);
  try {
    if (process.argv.includes('--all')) {
      const ids = (await db.query<{ id: string }>('SELECT id FROM parkings')).rows.map((row) => row.id);
      const result = await resolveMany(db, ids, { nowMs: Date.now(), actor: 'system:cli', reason: 'Manual full re-resolution.' });
      console.log(JSON.stringify(result));
    } else {
      let total = 0;
      for (;;) {
        const result = await resolveExpired(db, Date.now(), 500);
        total += result.resolved;
        if (result.resolved < 500) break;
      }
      console.log(JSON.stringify({ resolved: total }));
    }
  } finally {
    await db.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

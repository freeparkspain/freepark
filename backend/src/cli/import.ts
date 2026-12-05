import { CITIES, findCity } from '../../../shared/cities';
import { loadConfig } from '../config';
import { bootstrapReferenceData } from '../db/bootstrap';
import { createPgDb } from '../db/db';
import { runImport } from '../import/importRunner';
import { Logger } from '../sources/http';
import { buildRegistry } from '../sources/registry';

// Usage:
//   npm run import -- --source osm --city malaga
//   npm run import -- --source malaga-aparcamientos-rotacion --dry-run
//   npm run import -- --all
// --dry-run fetches and normalises WITHOUT a database (prints a summary).

/* eslint-disable no-console */
const consoleLogger: Logger = {
  debug: () => undefined,
  info: (obj, msg) => console.log(msg ?? '', JSON.stringify(obj)),
  warn: (obj, msg) => console.warn(msg ?? '', JSON.stringify(obj)),
  error: (obj, msg) => console.error(msg ?? '', JSON.stringify(obj)),
};

function arg(name: string): string | null {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] ?? null : null;
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const all = process.argv.includes('--all');
  const config = loadConfig(dryRun ? { DATABASE_URL: 'postgres://dry-run', ...process.env } : process.env);
  const registry = buildRegistry(config);
  const sourceId = arg('source');
  const cities = arg('city') ? [findCity(arg('city')!)] : CITIES;
  if (cities.some((city) => city === null)) throw new Error(`Unknown city "${arg('city')}"`);
  const adapters = all ? registry.adapters : registry.adapters.filter((adapter) => adapter.descriptor.id === sourceId);
  if (adapters.length === 0) {
    throw new Error(`Specify --all or --source <id>. Known sources: ${registry.adapters.map((a) => a.descriptor.id).join(', ')}`);
  }

  if (dryRun) {
    for (const adapter of adapters) {
      for (const city of cities) {
        if (!city || !adapter.descriptor.cityIds.includes(city.id)) continue;
        const result = await adapter.fetchCity(city, { logger: consoleLogger, nowMs: Date.now() });
        const claims = result.records.reduce<Record<string, number>>((acc, record) => {
          acc[record.claim.claim] = (acc[record.claim.claim] ?? 0) + 1;
          return acc;
        }, {});
        console.log(JSON.stringify({
          source: adapter.descriptor.id, city: city.id, complete: result.complete,
          records: result.records.length, rejected: result.rejected, claims,
          withEntrance: result.records.filter((record) => record.entrance).length,
          warnings: result.warnings, datasetModifiedAt: result.datasetModifiedAt,
          sample: result.records.slice(0, 2).map((record) => ({
            id: record.externalId, name: record.name, kind: record.kind, claim: record.claim.claim, evidence: record.claim.evidence,
          })),
        }, null, 2));
      }
    }
    return;
  }

  const db = createPgDb(config.DATABASE_URL, 4);
  try {
    await bootstrapReferenceData(db, registry.descriptors);
    let failed = false;
    for (const adapter of adapters) {
      for (const city of cities) {
        if (!city || !adapter.descriptor.cityIds.includes(city.id)) continue;
        const summary = await runImport(db, adapter, city, { logger: consoleLogger });
        console.log(JSON.stringify(summary, null, 2));
        if (summary.status === 'failed') failed = true;
      }
    }
    if (failed) process.exitCode = 2;
  } finally {
    await db.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

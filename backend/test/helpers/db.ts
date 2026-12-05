import { PGlite, Transaction } from '@electric-sql/pglite';
import { postgis } from '@electric-sql/pglite-postgis';
import { AppConfig, loadConfig } from '../../src/config';
import { bootstrapReferenceData } from '../../src/db/bootstrap';
import { Db } from '../../src/db/db';
import { migrate } from '../../src/db/migrate';
import { buildRegistry } from '../../src/sources/registry';

// ─── Real SQL in tests: PGlite (PostgreSQL in WASM) + PostGIS ─────────────────
// The production migrations and queries run unchanged; only the driver differs.

type Queryable = Pick<PGlite, 'query' | 'exec'> | Transaction;

function wrap(target: Queryable, root: PGlite | null): Db {
  const db: Db = {
    async query<T>(sql: string, params: unknown[] = []) {
      const result = await target.query<T>(sql, params as unknown[]);
      // node-postgres semantics: SELECT → number of rows; DML → affected rows.
      return { rows: result.rows, rowCount: Math.max(result.rows.length, result.affectedRows ?? 0) };
    },
    async exec(sql: string) {
      await target.exec(sql);
    },
    async transaction<T>(fn: (tx: Db) => Promise<T>) {
      if (!root) return fn(db); // already inside a transaction
      return root.transaction((tx) => fn(wrap(tx, null)));
    },
    async close() {
      if (root) await root.close();
    },
  };
  return db;
}

export function testConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'pglite://memory',
    LOG_LEVEL: 'silent',
    REPORT_HASH_SALT: 'test-salt-test-salt-test-salt',
    ADMIN_TOKEN: 'test-admin-token-0123456789abcdef',
    OVERPASS_URLS: 'https://overpass.invalid/api/interpreter',
    ...overrides,
  });
}

export async function createTestDb(config: AppConfig = testConfig()): Promise<Db> {
  const pg = new PGlite({ extensions: { postgis } });
  const db = wrap(pg, pg);
  await migrate(db);
  await bootstrapReferenceData(db, buildRegistry(config).descriptors);
  return db;
}

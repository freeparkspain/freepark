import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Db } from './db';

// ─── Forward-only SQL migrations ──────────────────────────────────────────────
// Files in backend/migrations named NNN_description.sql run once, in order,
// each inside a transaction, recorded in schema_migrations.

// Works from source (src/db) and from the build output (dist/backend/src/db).
export const MIGRATIONS_DIR = [
  process.env.MIGRATIONS_DIR,
  join(__dirname, '..', '..', 'migrations'),
  join(__dirname, '..', '..', '..', '..', 'migrations'),
  join(process.cwd(), 'migrations'),
].find((dir): dir is string => typeof dir === 'string' && existsSync(dir)) ?? join(process.cwd(), 'migrations');

export interface MigrationFile {
  name: string;
  sql:  string;
}

export function readMigrations(dir = MIGRATIONS_DIR): MigrationFile[] {
  return readdirSync(dir)
    .filter((file) => /^\d{3}_[a-z0-9_]+\.sql$/.test(file))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(dir, name), 'utf8') }));
}

/** Arbitrary constant: serialises concurrent migrators (API + worker start together). */
const MIGRATION_LOCK_KEY = 7_320_481;

export async function migrate(db: Db, migrations = readMigrations()): Promise<string[]> {
  return db.transaction(async (tx) => {
    // Transaction-scoped advisory lock: released automatically on commit/rollback.
    await tx.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY]);
    return applyMigrations(tx, migrations);
  });
}

async function applyMigrations(db: Db, migrations: MigrationFile[]): Promise<string[]> {
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const applied = new Set(
    (await db.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((row) => row.name),
  );
  const ran: string[] = [];
  for (const migration of migrations) {
    if (applied.has(migration.name)) continue;
    await db.transaction(async (tx) => {
      await tx.exec(migration.sql);
      await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [migration.name]);
    });
    ran.push(migration.name);
  }
  return ran;
}

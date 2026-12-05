import { Pool, PoolClient, types } from 'pg';

// ─── Database seam ────────────────────────────────────────────────────────────
// Production uses node-postgres against PostgreSQL + PostGIS. Tests run the
// SAME SQL and migrations against PGlite + PostGIS (see test/helpers/db.ts).

export interface QueryResult<T> {
  rows: T[];
  rowCount: number;
}

export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  /** Run a multi-statement script without parameters (migrations). */
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

// Return int8 (bigserial ids, counts) as JS numbers — every value we store is
// far below 2^53 — so pg and PGlite produce identical row shapes.
types.setTypeParser(20, (value) => Number(value));

function clientDb(client: PoolClient): Db {
  const db: Db = {
    async query<T>(sql: string, params: unknown[] = []) {
      const result = await client.query(sql, params);
      return { rows: result.rows as T[], rowCount: result.rowCount ?? 0 };
    },
    async exec(sql: string) {
      await client.query(sql);
    },
    async transaction<T>(fn: (tx: Db) => Promise<T>) {
      // Nested transactions are flattened into the outer one.
      return fn(db);
    },
    async close() {
      /* the pool owns the client */
    },
  };
  return db;
}

export function createPgDb(connectionString: string, max = 10): Db {
  const pool = new Pool({
    connectionString,
    max,
    // Bound every statement so a pathological query cannot pin a connection.
    statement_timeout: 15_000,
    idleTimeoutMillis: 30_000,
  });
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      const result = await pool.query(sql, params);
      return { rows: result.rows as T[], rowCount: result.rowCount ?? 0 };
    },
    async exec(sql: string) {
      await pool.query(sql);
    },
    async transaction<T>(fn: (tx: Db) => Promise<T>) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(clientDb(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

/** Normalise driver timestamp values to ISO strings. */
export function toIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  return null;
}

/** jsonb comes back parsed from both drivers; tolerate a string just in case. */
export function fromJson<T>(value: unknown): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}

import postgres from 'postgres';
import { MIGRATIONS } from './migrations.ts';

// A deliberately tiny DB abstraction: parameterised SQL + transactions.
// Two adapters implement it:
//   - PostgresDb (production, real connection pool)
//   - PgliteDb   (local dev + tests: real Postgres compiled to WASM, in-process)
// Both speak the same SQL, so tests exercise the exact queries prod runs.

export interface Queryable {
  q<T = Record<string, any>>(text: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  tx<T>(fn: (t: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  readonly kind: 'postgres' | 'pglite';
}

class PostgresDb implements Db {
  readonly kind = 'postgres' as const;
  constructor(private sql: postgres.Sql) {}
  async q<T>(text: string, params: unknown[] = []): Promise<T[]> {
    return (await this.sql.unsafe(text, params as any[])) as unknown as T[];
  }
  async tx<T>(fn: (t: Queryable) => Promise<T>): Promise<T> {
    return (await this.sql.begin(async (s) => {
      const t: Queryable = { q: async (text, params = []) => (await s.unsafe(text, params as any[])) as any };
      return fn(t);
    })) as T;
  }
  async close() {
    await this.sql.end({ timeout: 5 });
  }
}

class PgliteDb implements Db {
  readonly kind = 'pglite' as const;
  constructor(private db: any) {}
  async q<T>(text: string, params: unknown[] = []): Promise<T[]> {
    const r = await this.db.query(text, params);
    return r.rows as T[];
  }
  async tx<T>(fn: (t: Queryable) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx: any) => {
      const t: Queryable = { q: async (text, params = []) => (await tx.query(text, params)).rows };
      return fn(t);
    });
  }
  async close() {
    await this.db.close();
  }
}

export async function createDb(databaseUrl: string | undefined, pgliteDir?: string): Promise<Db> {
  let db: Db;
  if (databaseUrl) {
    const sql = postgres(databaseUrl, {
      max: Number(process.env.DB_POOL_MAX ?? 5), // session pooler: keep it small on free tiers
      idle_timeout: 30,
      ssl: /sslmode=require|neon\.tech|supabase/.test(databaseUrl) ? 'require' : undefined,
      onnotice: () => {},
    });
    db = new PostgresDb(sql);
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    db = new PgliteDb(pgliteDir ? new PGlite(pgliteDir) : new PGlite());
  }
  await migrate(db);
  return db;
}

/** Forward-only, versioned migrations recorded in schema_migrations. */
export async function migrate(db: Db): Promise<void> {
  await db.q(`CREATE TABLE IF NOT EXISTS schema_migrations (version int PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const done = new Set((await db.q<{ version: number }>(`SELECT version FROM schema_migrations`)).map((r) => Number(r.version)));
  for (const m of MIGRATIONS) {
    if (done.has(m.version)) continue;
    await db.tx(async (t) => {
      for (const stmt of m.sql.split(/;\s*$/m).map((s) => s.trim()).filter(Boolean)) await t.q(stmt);
      await t.q(`INSERT INTO schema_migrations(version) VALUES ($1)`, [m.version]);
    });
  }
}

/** numeric/bigint columns arrive as strings; normalise at the edge. */
export const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
export const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
export const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
export const dateStr = (v: unknown): string => {
  // We SELECT dates as ::text, but tolerate Date objects (UTC midnight) too.
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};

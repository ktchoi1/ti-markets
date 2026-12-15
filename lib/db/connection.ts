import postgres, { type Sql } from "postgres";

declare global {
  // eslint-disable-next-line no-var
  var __tigerMarketsSql: Sql | undefined;
}

/**
 * Server-side PostgreSQL connection shared by Next route handlers and the
 * Netlify scheduled function. Callers must never expose this module to client
 * components because it reads DATABASE_URL.
 */
export function database(): Sql {
  if (globalThis.__tigerMarketsSql) return globalThis.__tigerMarketsSql;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required for database operations.");
  const sql = postgres(connectionString, {
    // Transaction-mode poolers (Supabase :6543) are safest with one checkout per
    // warm isolate. Parallel queries must queue on this single client instead of
    // opening multiple pooler sessions that can stall Netlify SSR.
    max: 1,
    idle_timeout: 20,
    connect_timeout: 10,
    prepare: false,
    ssl: process.env.NODE_ENV === "production" ? "require" : undefined,
    transform: { undefined: null },
  });
  globalThis.__tigerMarketsSql = sql;
  return sql;
}

export function numeric(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`Invalid database numeric value: ${String(value)}`);
  return parsed;
}

import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";
import { databaseUrl } from "./url";

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * How long the app waits to connect before it fails, so the error page can show
 * the form. There is no limit on an answer: when one fires, node-postgres leaves
 * the query running, the rollback queues behind it, and the connection goes
 * back to the pool inside an open transaction that the next request commits.
 * /api/health has its own limit, in app/lib/health.ts.
 */
const CONNECT_MS = 10_000;

/** The app's connection pool. Migrations and the backup scripts use their own. */
export function appPool(url: string, connectMs = CONNECT_MS): Pool {
  const pool = new Pool({ connectionString: url, max: Number(process.env.PG_POOL_MAX ?? 5), connectionTimeoutMillis: connectMs });
  // Neon drops idle connections when it sleeps. Without a listener that is an
  // uncaught exception. The pool opens a new connection on the next query.
  pool.on("error", (e) => console.warn(`Database connection closed: ${e.message}`));
  return pool;
}

let cached: Db | undefined;

// Opened on first use so `next build` works without a database.
export function getDb(): Db {
  cached ??= drizzle({ client: appPool(databaseUrl()), schema, casing: "snake_case" });
  return cached;
}

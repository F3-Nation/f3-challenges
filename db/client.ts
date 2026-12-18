import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";
import { databaseUrl } from "./url";

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * How long the app waits for the database, to connect or for an answer, before
 * it fails so the error page can show the form. The answer limit is kept by
 * this process: a server-side statement_timeout cannot fire when the database
 * hangs, and this covers a hang on a connection already open. The scripts that
 * call getDb share it. None of their queries, or the app's, comes near it.
 */
const WAIT_MS = 10_000;

/** The app's connection pool. Migrations and the backup scripts use their own. */
export function appPool(url: string, waitMs = WAIT_MS): Pool {
  const pool = new Pool({ connectionString: url, max: 5, connectionTimeoutMillis: waitMs, query_timeout: waitMs });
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

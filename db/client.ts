import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";
import { databaseUrl } from "./url";

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

let cached: Db | undefined;

// Opened on first use so `next build` works without a database.
export function getDb(): Db {
  if (cached) return cached;
  const pool = new Pool({
    connectionString: databaseUrl(),
    max: 5,
    connectionTimeoutMillis: 10_000, // fail, so the error page can show the form
  });
  // Neon drops idle connections when it sleeps. Without a listener that is an
  // uncaught exception. The pool opens a new connection on the next query.
  pool.on("error", (e) => console.warn(`Database connection closed: ${e.message}`));
  cached = drizzle({ client: pool, schema, casing: "snake_case" });
  return cached;
}

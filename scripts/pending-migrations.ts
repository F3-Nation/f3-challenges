// Lists the migrations in db/migrations that the database at
// DATABASE_URL_UNPOOLED has not applied. Reads only. Exit 0: none pending.
// Exit 1: some pending (names printed). Exit 2: could not tell.
// infra/envs/prod/deploy.sh runs it against prod before every deploy; a person
// applies pending migrations with npm run db:migrate (docs/runbook.md).
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";

export type Journal = { entries: { tag: string; when: number }[] };

/** Drizzle applies every migration newer than the newest one it recorded. */
export function pendingTags(journal: Journal, lastApplied: number | null): string[] {
  return journal.entries.filter((e) => lastApplied === null || e.when > lastApplied).map((e) => e.tag);
}

/** created_at of the newest applied migration, or null when none has run. */
export async function lastApplied(url: string): Promise<number | null> {
  const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 15_000 });
  try {
    const table = await pool.query<{ t: string | null }>("select to_regclass('drizzle.__drizzle_migrations')::text as t");
    if (!table.rows[0]?.t) return null;
    const last = await pool.query<{ last: string | null }>("select max(created_at)::text as last from drizzle.__drizzle_migrations");
    return last.rows[0]?.last ? Number(last.rows[0].last) : null;
  } finally {
    await pool.end();
  }
}

export const readJournal = (): Journal =>
  JSON.parse(readFileSync("db/migrations/meta/_journal.json", "utf8")) as Journal;

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED;
  if (!url) {
    console.error("DATABASE_URL_UNPOOLED is not set.");
    process.exit(2);
  }
  const host = new URL(url).hostname;
  const pending = pendingTags(readJournal(), await lastApplied(url));
  if (pending.length === 0) {
    console.log(`No pending migrations on ${host}.`);
    return;
  }
  console.log(`Pending on ${host}: ${pending.join(", ")}`);
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e: unknown) => {
    console.error(`Could not check migrations: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  });
}

import { randomUUID } from "node:crypto";
import { Client } from "pg";

// Every checkout shares one local Postgres, so each test run names its own
// databases, `<run>_test` or `<run>_e2e...`, and drops them when it ends.
const RUN = "f3_challenges_run_[0-9a-f]{8}";
export const newRun = () => `f3_challenges_run_${randomUUID().slice(0, 8)}`;

/**
 * Holds `name`, a run or a database, until the returned function is called.
 * Postgres lets go by itself when a run is killed, so a run nobody holds is a
 * leftover, and its databases are dropped here.
 * `url` is any database on the server.
 */
export async function claim(url: string, name: string): Promise<() => Promise<void>> {
  // Postgres keeps these locks per database, so every run takes them in `postgres`.
  const adminUrl = new URL(url);
  adminUrl.pathname = "/postgres";
  const admin = new Client({ connectionString: adminUrl.href });
  await admin.connect();

  const lock = async (key: string) =>
    (await admin.query<{ ok: boolean }>("select pg_try_advisory_lock(hashtext($1)) as ok", [key])).rows[0].ok;
  const dropRuns = async (pattern: string) => {
    const found = await admin.query<{ db: string; run: string }>(
      "select datname as db, substring(datname from $1) as run from pg_database where datname ~ $1",
      [pattern],
    );
    for (const { db, run } of found.rows) {
      if (!(await lock(run))) continue;
      await admin.query(`drop database if exists "${db}" with (force)`);
      await admin.query("select pg_advisory_unlock(hashtext($1))", [run]);
    }
  };

  try {
    if (!(await lock(name))) throw new Error(`Another test run is using ${name}. Wait for it to end, or unset TEST_DATABASE_URL.`);
    await dropRuns(`^${RUN}`);
  } catch (e) {
    await admin.end();
    throw e;
  }
  return async () => {
    if (new RegExp(`^${RUN}$`).test(name)) await dropRuns(`^${name}`);
    await admin.end();
  };
}

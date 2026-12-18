import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db/client";
import { backupStatus } from "./backup-status";

/**
 * How long /api/health waits for the database. The shared pool has no answer
 * limit (see db/client.ts), but this check only reads, so it can stop waiting
 * on its own and leave the query to finish whenever the database answers.
 */
const WAIT_MS = 10_000;

export type Health = { ok: boolean; database: boolean; backupAgeHours: number | null };

export async function checkHealth(open: () => Db = getDb, waitMs = WAIT_MS): Promise<Health> {
  const health: Health = { ok: false, database: false, backupAgeHours: null };
  const check = async () => {
    const db = open();
    await db.execute(sql`select 1`);
    health.database = true;
    const status = await backupStatus(db);
    health.backupAgeHours = status.ageHours;
    health.ok = !status.stale;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const giveUp = new Promise<void>((done) => {
    timer = setTimeout(done, waitMs);
  });
  // A failure leaves the answer as it stands: the database did not respond, or
  // it did and the backup status could not be read.
  await Promise.race([check().catch(() => {}), giveUp]);
  clearTimeout(timer);
  return { ...health };
}

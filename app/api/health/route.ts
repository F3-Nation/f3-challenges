import { sql } from "drizzle-orm";
import { backupStatus } from "@/app/lib/backup-status";
import { getDb } from "@/db/client";

// Read by health.yml and by anyone checking the site. Says nothing about PAX.
export const dynamic = "force-dynamic";

export async function GET() {
  let database = false;
  let backupAgeHours: number | null = null;
  let stale = true;
  try {
    const db = getDb();
    await db.execute(sql`select 1`);
    database = true;
    const status = await backupStatus(db);
    backupAgeHours = status.ageHours;
    stale = status.stale;
  } catch {
    // The answer below says the database did not respond. Nothing else leaks.
  }
  const ok = database && !stale;
  return Response.json(
    { ok, database, backupAgeHours },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}

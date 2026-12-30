import { and, asc, eq, gte } from "drizzle-orm";
import type { Db } from "@/db/client";
import { ledgerEntry, season } from "@/db/schema";
import { settleVoid } from "./awards";
import { isRealDate, lastLoggableDay, localToday } from "./dates";
import { notVoided, SYNC_ACTOR, voidEntry, type LedgerRow } from "./ledger";

// Takes back what the attendance sync credited since a moment, for a run that
// credited wrongly. scripts/void-run.ts asks a person first.

const USAGE = "npm run void:run -- --actor system:attendance --since 2027-01-08T20:00:00-06:00";

/** The moment to void from, or an error in plain words. A time with no zone is refused: it would mean this machine's. */
export function sinceOf(args: string[]): Date {
  const given = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = [args[i], args[i + 1]];
    if (!["--actor", "--since"].includes(flag)) throw new Error(`Unknown option: ${flag}. Usage: ${USAGE}`);
    if (!value || given.has(flag)) throw new Error(`Give ${flag} once, with a value. Usage: ${USAGE}`);
    given.set(flag, value);
  }
  if (given.get("--actor") !== SYNC_ACTOR) throw new Error(`--actor must be ${SYNC_ACTOR}. Nothing else can be voided in bulk.`);
  const since = given.get("--since") ?? "";
  const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(since) ? new Date(since) : null;
  if (!at || Number.isNaN(at.getTime())) throw new Error(`--since needs a date, a time and an offset, such as 2027-01-08T20:00:00-06:00.`);
  // Date rolls February 30 over to March 2, which would void from another day than the one typed.
  if (!isRealDate(since.slice(0, 10))) throw new Error(`${since.slice(0, 10)} is not a real date.`);
  return at;
}

/**
 * The sync's live credits written at or after `since`, oldest first. Refused
 * while a season is still crediting, which would add them back. One left On
 * after its last day to log is not: no run credits it (`currentSeason`).
 */
export async function syncCredits(db: Db, since: Date): Promise<LedgerRow[]> {
  const on = (await db.select().from(season).where(eq(season.autopilot, "on"))).filter((s) => lastLoggableDay(s) >= localToday(s.timezone));
  if (on.length) throw new Error(`The attendance mode of ${on[0].name} is On, so the next run would add these back. Set it to Off or Shadow first.`);
  return db
    .select()
    .from(ledgerEntry)
    .where(
      and(
        eq(ledgerEntry.kind, "credit"),
        eq(ledgerEntry.source, "f3nation"),
        eq(ledgerEntry.actor, SYNC_ACTOR),
        gte(ledgerEntry.createdAt, since),
        notVoided,
      ),
    )
    .orderBy(asc(ledgerEntry.createdAt), asc(ledgerEntry.id));
}

/**
 * Voids each one and settles the awards with it. The voids carry the sync's own
 * actor, so a later good run can credit the same posts again. Stopped halfway,
 * run it again for the rest.
 */
export async function voidCredits(db: Db, rows: LedgerRow[]): Promise<number> {
  let voided = 0;
  for (const row of rows) {
    const r = await voidEntry(db, {
      entryId: row.id,
      actor: SYNC_ACTOR,
      source: "f3nation",
      requestId: `void-run:${row.id}`,
      note: "Taken back with a run of the attendance sync.",
      then: async (tx, entry) => void (await settleVoid(tx, entry)),
    });
    if (r.ok) voided++;
  }
  return voided;
}

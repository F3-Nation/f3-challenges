import { sql } from "drizzle-orm";
import { CENTRAL, localToday } from "../app/lib/dates";
import type { Db, Tx } from "./client";

// Empties the roster before the first public season opens: every PAX and all
// that hangs on them. scripts/reset-pax.ts asks the person. The ledger refuses
// deletes, so this turns that one guard off and on again inside its own
// transaction, and the conditions below stop it for good once a season is on.

/** What goes, children first. */
const CLEARED = ["ledger_entry", "event_attendance", "attendance_hold", "pax_pin", "pax_token", "pax"] as const;
/** What must come out exactly as it went in. */
const KEPT = ["ao", "activity", "activity_rule", "season", "gauntlet_month", "user"] as const;

export type Counts = Record<string, number>;
export type Preview = { clear: Counts; keep: Counts };

const BACKUP_HOURS = 2;

async function count(tx: Db | Tx, tables: readonly string[]): Promise<Counts> {
  const out: Counts = {};
  for (const t of tables) {
    const { rows } = await tx.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(t)}`);
    out[t] = rows[0].n;
  }
  return out;
}

/** What a reset would clear and keep. Throws, in plain words, when it must not run. */
export async function previewReset(tx: Db | Tx, now = new Date()): Promise<Preview> {
  const { rows } = await tx.execute<{ started: number; foreign_rows: number; backup_hours: number | null }>(sql`
    select
      (select count(*) from season where is_public and starts_on <= ${localToday(CENTRAL, now)})::int as started,
      (select count(*) from ledger_entry e join season s on s.id = e.season_id where s.is_public)::int as foreign_rows,
      (select extract(epoch from now() - max(at)) / 3600 from heartbeat where job = 'backup')::float as backup_hours
  `);
  const [state] = rows;
  if (state.started) throw new Error("A public season has started. This never runs again after that.");
  if (state.foreign_rows) throw new Error("A public season already has entries in the ledger. Nothing was changed.");
  if (state.backup_hours === null || state.backup_hours > BACKUP_HOURS)
    throw new Error(`The last tested backup is not from the last ${BACKUP_HOURS} hours. Run the backup by hand first (docs/runbook.md).`);
  return { clear: await count(tx, CLEARED), keep: await count(tx, KEPT) };
}

const same = (a: Counts, b: Counts) => Object.keys(a).every((k) => a[k] === b[k]);

/** Clears exactly what `agreed` showed, all or nothing. */
export async function resetPax(db: Db, agreed: Preview, now = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    // Nobody can log or sign in between the count and the delete.
    await tx.execute(sql`lock table pax, pax_token, ledger_entry, event_attendance in access exclusive mode`);
    const before = await previewReset(tx, now);
    if (!same(agreed.clear, before.clear) || !same(agreed.keep, before.keep))
      throw new Error("Something changed since the counts were shown. Nothing was cleared. Run it again.");

    await tx.execute(sql`alter table ledger_entry disable trigger ledger_entry_no_change`);
    for (const t of CLEARED) await tx.execute(sql`delete from ${sql.identifier(t)}`);
    await tx.execute(sql`alter table ledger_entry enable trigger ledger_entry_no_change`);

    const left = await count(tx, CLEARED);
    if (Object.values(left).some(Boolean) || !same(before.keep, await count(tx, KEPT)))
      throw new Error("The counts after clearing are not right. Everything was put back.");
  });
}

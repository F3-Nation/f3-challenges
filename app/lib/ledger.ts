import { and, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { activity, activityRule, ao, ledgerEntry, season } from "@/db/schema";
import type { Db, Tx } from "@/db/client";
import { claimKey } from "./claim-key";
import { editableWindow, isRealDate, localToday } from "./dates";
import { newId } from "./ids";

export type LedgerRow = typeof ledgerEntry.$inferSelect;
export type Source = LedgerRow["source"];
export type Result =
  | { ok: true; entry: LedgerRow; repeated: boolean }
  | { ok: false; reason: string };

const no = (reason: string): Result => ({ ok: false, reason });

export const notVoided = sql`not exists (select 1 from ledger_entry v where v.voids_id = ${ledgerEntry.id})`;

/**
 * Newest first, in a stable order. A counter's award, and the void that takes
 * it back, are written by the evaluator in the same transaction as the amount
 * or undo that caused them, so they share its created_at. They count as just
 * after it: in a newest-first list the award sits right above the amount that
 * earned it. The id settles any other tie, so a reload never reorders rows.
 */
export const newestFirst = [
  desc(ledgerEntry.createdAt),
  sql`${ledgerEntry.source} = 'evaluator' desc`,
  desc(ledgerEntry.id),
];

/** One writer per PAX at a time, so cap checks cannot race. */
export async function lockPax(tx: Tx, paxId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${paxId}, 0))`,
  );
}

/** The rule in force on `day`: latest start date, then latest version. */
export async function ruleOn(tx: Tx | Db, activityId: string, day: string) {
  const [rule] = await tx
    .select()
    .from(activityRule)
    .where(
      and(
        eq(activityRule.activityId, activityId),
        lte(activityRule.effectiveFrom, day),
      ),
    )
    .orderBy(desc(activityRule.effectiveFrom), desc(activityRule.version))
    .limit(1);
  return rule;
}

type ActivityRow = typeof activity.$inferSelect;
type SeasonRow = typeof season.$inferSelect;

/** What a PAX reads after the last loggable day, when logging has closed. */
export const LOGGING_CLOSED = "Logging for this challenge has closed. Ask an organizer to add points.";
export const UNDO_CLOSED = "Logging for this challenge has closed. Ask an organizer to change an entry.";

/**
 * Why a row for this activity cannot be written on `day`, or null: a date that
 * is not real or is in the future, outside the activity's days, older than a
 * PAX may log, or a missing note.
 */
export function entryProblem(
  a: Pick<ActivityRow, "startsOn" | "endsOn" | "noteRequired">,
  s: SeasonRow,
  input: { day: string; source: Source; note?: string },
  now: Date,
): string | null {
  const today = localToday(s.timezone, now);
  if (!isRealDate(input.day) || input.day > today) return "Pick a date.";
  const from = a.startsOn ?? s.startsOn;
  const to = a.endsOn ?? s.endsOn;
  if (input.day < from || input.day > to)
    return "That date is outside this challenge.";
  if (input.source === "pax" && input.day < editableWindow(s, today).from)
    return LOGGING_CLOSED;
  if (a.noteRequired && !input.note?.trim()) return "Add a short note.";
  return null;
}

export type CreditInput = {
  paxId: string;
  activityId: string;
  aoId?: string | null;
  day: string;
  note?: string;
  source: Source;
  actor: string;
  requestId: string;
  eventInstanceId?: number;
  /** The evaluator's Gauntlet or Modified Gauntlet: the AOs it was judged against. */
  gauntletAos?: string[];
};

export async function credit(
  db: Db,
  input: CreditInput,
  now = new Date(),
): Promise<Result> {
  return db.transaction((tx) => creditIn(tx, input, now));
}

/**
 * `credit` inside a transaction the caller already holds, so the awards
 * evaluator can read, decide and write under one PAX lock. Taking the lock
 * again in the same transaction is harmless.
 */
export async function creditIn(
  tx: Tx,
  input: CreditInput,
  now = new Date(),
): Promise<Result> {
  await lockPax(tx, input.paxId);

  const [earlier] = await tx
    .select()
    .from(ledgerEntry)
    .where(eq(ledgerEntry.requestId, input.requestId));
  if (earlier) {
    return earlier.paxId === input.paxId
      ? { ok: true, entry: earlier, repeated: true }
      : no("That request was already used.");
  }

  const [found] = await tx
    .select({ a: activity, s: season })
    .from(activity)
    .innerJoin(season, eq(season.id, activity.seasonId))
    .where(eq(activity.id, input.activityId));
  if (!found || found.a.status !== "published") return no("Not open yet.");
  const { a, s } = found;
  if (a.kind === "counter") return no("Log an amount for this one.");
  if (a.kind === "award" && input.source === "pax")
    return no("Organizers award this one.");

  const bad = entryProblem(a, s, input, now);
  if (bad) return no(bad);

  if (a.aoKind) {
    const [place] = input.aoId
      ? await tx.select().from(ao).where(eq(ao.id, input.aoId))
      : [];
    if (!place) return no("Pick an AO.");
    if ((a.aoKind === "outpost") !== (place.kind === "outpost"))
      return no("Use the Outpost button for Outpost, and only for Outpost.");
  }

  const rule = await ruleOn(tx, a.id, input.day);
  if (!rule) return no("This one has no points yet.");

  const live = await tx
    .select({ key: ledgerEntry.claimKey })
    .from(ledgerEntry)
    .where(
      and(
        eq(ledgerEntry.paxId, input.paxId),
        eq(ledgerEntry.activityId, a.id),
        eq(ledgerEntry.kind, "credit"),
        notVoided,
      ),
    );
  if (rule.seasonCap !== null && live.length >= rule.seasonCap)
    return no(`Limit reached: ${rule.seasonCap} this season.`);

  const used = new Set(live.map((r) => r.key));
  const keys = Array.from({ length: rule.capCount }, (_, slot) =>
    claimKey({
      paxId: input.paxId,
      activityId: a.id,
      aoId: rule.perAo ? (input.aoId ?? null) : null,
      period: rule.capPeriod,
      day: input.day,
      slot,
    }),
  );
  const key = keys.find((k) => !used.has(k));
  if (!key) return no("Already logged.");

  const [entry] = await tx
    .insert(ledgerEntry)
    .values({
      id: newId(),
      seasonId: s.id,
      paxId: input.paxId,
      activityId: a.id,
      ruleId: rule.id,
      aoId: input.aoId ?? null,
      kind: "credit",
      source: input.source,
      activityDate: input.day,
      points: rule.points,
      claimKey: key,
      eventInstanceId: input.eventInstanceId ?? null,
      gauntletAos: input.gauntletAos ?? null,
      note: input.note?.trim() || null,
      actor: input.actor,
      requestId: input.requestId,
    })
    .onConflictDoNothing()
    .returning();
  return entry
    ? { ok: true, entry, repeated: false }
    : no("Already logged.");
}

/**
 * Runs inside the void's transaction, after the void is written, with the PAX
 * still locked. What it writes lands with the void or not at all.
 */
export type AfterVoid = (tx: Tx, voided: LedgerRow) => Promise<void>;

/**
 * Cancels one row by adding its opposite. `onlyOwn` is the PAX undo: their own
 * taps, while the date is still inside the log window. `then` runs only when a
 * void was written.
 */
export async function voidEntry(
  db: Db,
  input: {
    entryId: string;
    actor: string;
    source: Source;
    requestId: string;
    note?: string;
    onlyOwn?: { paxId: string };
    then?: AfterVoid;
  },
  now = new Date(),
): Promise<Result> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ e: ledgerEntry, s: season })
      .from(ledgerEntry)
      .innerJoin(season, eq(season.id, ledgerEntry.seasonId))
      .where(eq(ledgerEntry.id, input.entryId));
    if (!row || row.e.kind === "void") return no("That entry is not here.");
    if (input.onlyOwn) {
      const today = localToday(row.s.timezone, now);
      if (row.e.paxId !== input.onlyOwn.paxId || row.e.source !== "pax")
        return no("That entry is not here.");
      if (row.e.activityDate < editableWindow(row.s, today).from)
        return no(UNDO_CLOSED);
    }
    await lockPax(tx, row.e.paxId);
    const [entry] = await tx
      .insert(ledgerEntry)
      .values({
        id: newId(),
        seasonId: row.e.seasonId, // the trigger copies the rest from the row
        paxId: row.e.paxId,
        kind: "void",
        source: input.source,
        activityDate: row.e.activityDate,
        points: 0,
        voidsId: row.e.id,
        note: input.note?.trim() || null,
        actor: input.actor,
        requestId: input.requestId,
      })
      .onConflictDoNothing()
      .returning();
    if (!entry) return no("Already undone.");
    await input.then?.(tx, row.e);
    return { ok: true, entry, repeated: false };
  });
}

/** Points per PAX. Voids carry negative points, so a plain sum is right. */
export async function totals(db: Db | Tx, seasonId: string, paxIds?: string[]) {
  return db
    .select({
      paxId: ledgerEntry.paxId,
      points: sql<number>`sum(${ledgerEntry.points})::int`,
    })
    .from(ledgerEntry)
    .where(
      and(
        eq(ledgerEntry.seasonId, seasonId),
        paxIds ? inArray(ledgerEntry.paxId, paxIds) : undefined,
      ),
    )
    .groupBy(ledgerEntry.paxId);
}

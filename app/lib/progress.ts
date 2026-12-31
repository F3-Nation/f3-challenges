import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db, Tx } from "@/db/client";
import { activity, activityRule, ledgerEntry, season } from "@/db/schema";
import { claimKey } from "./claim-key";
import { newId } from "./ids";
import { entryProblem, lockPax, notVoided, ruleOn, type AfterVoid, type LedgerRow, type Source } from "./ledger";
import { AMOUNT_MESSAGE, amountOf, amountWithUnit } from "./log-lines";

// A counter adds up amounts, such as miles, to a target. Each amount is a
// `progress` row with 0 points. The points come from one `credit` written by
// the evaluator when the live amounts reach the target. Undoing an amount that
// takes the sum back below the target voids that credit in the same transaction.

export const EVALUATOR = "system:progress";

/**
 * The amount box, read as text: z.coerce.number() turns an empty box into 0.
 * The most at a time is the target, checked in addProgress.
 */
export const amountField = z.string(AMOUNT_MESSAGE).transform((text, ctx) => {
  const n = amountOf(text);
  if (n === null) ctx.addIssue({ code: "custom", message: AMOUNT_MESSAGE });
  return n ?? 0;
});

/** The same, or "rest" to finish a day of a counter with a daily limit. */
export const amountOrRest = z.string(AMOUNT_MESSAGE).transform((text, ctx) => {
  if (text === "rest") return "rest" as const;
  const n = amountOf(text);
  if (n === null) ctx.addIssue({ code: "custom", message: AMOUNT_MESSAGE });
  return n ?? 0;
});

export type ProgressInput = {
  paxId: string;
  activityId: string;
  /** "rest" is what the day still needs to reach the counter's daily limit. */
  amount: number | "rest";
  day: string;
  note?: string;
  source: Source;
  actor: string;
  requestId: string;
};

export type ProgressResult =
  | {
      ok: true;
      entry: LedgerRow;
      /** The live award after this amount, new or earlier, or null. */
      award: LedgerRow | null;
      /** True when this amount wrote the award, also when the same press is sent again. */
      awarded: boolean;
      /** An organizer took the award away, so it does not pay again. */
      removed: boolean;
      soFar: number;
      target: number;
      unit: string;
      repeated: boolean;
    }
  | { ok: false; reason: string };

const no = (reason: string): ProgressResult => ({ ok: false, reason });

/** A PAX's live amounts, one row for each counter and day. Postgres adds them, so decimals stay exact. */
const byDay = (tx: Tx | Db, paxId: string) =>
  tx
    .select({
      activityId: ledgerEntry.activityId,
      day: ledgerEntry.activityDate,
      amount: sql<string>`sum(${ledgerEntry.quantity})`.as("amount"),
      undoId: sql<string | null>`(array_agg(${ledgerEntry.id} order by ${ledgerEntry.createdAt} desc) filter (where ${ledgerEntry.source} = 'pax'))[1]`.as("undo_id"),
    })
    .from(ledgerEntry)
    .where(and(eq(ledgerEntry.paxId, paxId), eq(ledgerEntry.kind, "progress"), notVoided))
    .groupBy(ledgerEntry.activityId, ledgerEntry.activityDate)
    .as("by_day");

/** Every day a PAX has an amount on, and what each counter has counted so far, with its daily limit applied. */
export async function loadAmounts(db: Db, paxId: string, seasonId: string) {
  const d = byDay(db, paxId);
  const rows = await db
    .select({
      activityId: activity.id,
      day: d.day,
      amount: sql<string>`${d.amount}::text`,
      undoId: d.undoId,
      soFar: sql<string>`sum(least(${d.amount}, ${activity.dailyLimit})) over (partition by ${activity.id})::text`,
    })
    .from(d)
    .innerJoin(activity, eq(activity.id, d.activityId))
    .where(eq(activity.seasonId, seasonId))
    .orderBy(d.day);
  return rows.map((r) => ({ ...r, amount: Number(r.amount), soFar: Number(r.soFar) }));
}

/** What a PAX's live amounts for one counter count for. `least` skips a null, so no limit counts it all. */
export async function amountSoFar(tx: Tx | Db, paxId: string, activityId: string): Promise<number> {
  const d = byDay(tx, paxId);
  const [row] = await tx
    .select({ sum: sql<string>`coalesce(sum(least(${d.amount}, ${activity.dailyLimit})), 0)::text` })
    .from(d)
    .innerJoin(activity, eq(activity.id, d.activityId))
    .where(eq(activity.id, activityId));
  return Number(row.sum);
}

/** What `day` still needs to reach the daily limit, 0 or less when it is there. */
async function restOf(tx: Tx, paxId: string, activityId: string, day: string, limit: number): Promise<number> {
  const d = byDay(tx, paxId);
  const [row] = await tx
    .select({ rest: sql<string>`(${limit}::numeric - coalesce(sum(${d.amount}), 0))::text` })
    .from(d)
    .where(and(eq(d.activityId, activityId), eq(d.day, day)));
  return Number(row.rest);
}

/** The counter's live award for this PAX, with the target it was paid at. */
async function liveAward(tx: Tx, paxId: string, activityId: string) {
  const [row] = await tx
    .select({ e: ledgerEntry, target: activityRule.target })
    .from(ledgerEntry)
    .innerJoin(activityRule, eq(activityRule.id, ledgerEntry.ruleId))
    .where(
      and(
        eq(ledgerEntry.paxId, paxId),
        eq(ledgerEntry.activityId, activityId),
        eq(ledgerEntry.kind, "credit"),
        notVoided,
      ),
    )
    .limit(1);
  return row;
}

/**
 * An organizer's void of a counter award: a void that carries the award's
 * claim key, which the trigger copies. Amounts have none.
 */
export const awardTakenBy = (paxId: string) =>
  and(
    eq(ledgerEntry.paxId, paxId),
    eq(ledgerEntry.kind, "void"),
    eq(ledgerEntry.source, "organizer"),
    sql`${ledgerEntry.claimKey} is not null`,
  );

/**
 * Whether an organizer took this counter's award away from this PAX. The
 * evaluator never pays it back on its own after that.
 */
async function takenByOrganizer(tx: Tx, paxId: string, activityId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: ledgerEntry.id })
    .from(ledgerEntry)
    .where(and(awardTakenBy(paxId), eq(ledgerEntry.activityId, activityId)))
    .limit(1);
  return !!row;
}

/** Adds an amount to a counter, and pays its points once the sum reaches the target. */
export async function addProgress(db: Db, input: ProgressInput, now = new Date()): Promise<ProgressResult> {
  return db.transaction(async (tx) => {
    await lockPax(tx, input.paxId);

    const [found] = await tx
      .select({ a: activity, s: season })
      .from(activity)
      .innerJoin(season, eq(season.id, activity.seasonId))
      .where(eq(activity.id, input.activityId));

    const [earlier] = await tx.select().from(ledgerEntry).where(eq(ledgerEntry.requestId, input.requestId));
    if (earlier) {
      if (earlier.paxId !== input.paxId || earlier.kind !== "progress" || !found) return no("That request was already used.");
      // A retry after a dropped connection: answer with how things stand now.
      const award = await liveAward(tx, input.paxId, found.a.id);
      const rule = earlier.ruleId ? (await tx.select().from(activityRule).where(eq(activityRule.id, earlier.ruleId)))[0] : undefined;
      return {
        ok: true,
        entry: earlier,
        award: award?.e ?? null,
        // The award this amount wrote, if it is still live.
        awarded: award?.e.requestId === `award:${earlier.id}`,
        removed: !award && (await takenByOrganizer(tx, input.paxId, found.a.id)),
        soFar: await amountSoFar(tx, input.paxId, found.a.id),
        target: rule?.target ?? 0,
        unit: found.a.unit ?? "",
        repeated: true,
      };
    }

    if (!found || found.a.status !== "published") return no("Not open yet.");
    const { a, s } = found;
    if (a.kind !== "counter" || !a.unit)
      return no(input.source === "pax" ? "Tap Log for this one." : "This one takes no amount. Leave the amount empty.");
    const bad = entryProblem(a, s, input, now);
    if (bad) return no(bad);

    const rule = await ruleOn(tx, a.id, input.day);
    if (!rule || rule.target === null) return no("This one has no points yet.");
    let amount = input.amount;
    if (amount === "rest") {
      if (a.dailyLimit === null) return no("Enter an amount above 0.");
      amount = await restOf(tx, input.paxId, a.id, input.day, a.dailyLimit);
      if (amount <= 0) return no("Already logged. That day is done.");
    }
    if (!Number.isFinite(amount) || amount <= 0) return no("Enter an amount above 0.");
    if (a.dailyLimit !== null && amount > a.dailyLimit)
      return no(`Only ${amountWithUnit(a.dailyLimit, a.unit)} count each day. Enter that or less.`);
    if (amount > rule.target) return no(`Enter at most ${amountWithUnit(rule.target, a.unit)} at a time.`);

    const [entry] = await tx
      .insert(ledgerEntry)
      .values({
        id: newId(),
        seasonId: s.id,
        paxId: input.paxId,
        activityId: a.id,
        ruleId: rule.id,
        kind: "progress",
        source: input.source,
        activityDate: input.day,
        quantity: amount,
        points: 0,
        note: input.note?.trim() || null,
        actor: input.actor,
        requestId: input.requestId,
      })
      .returning();

    const soFar = await amountSoFar(tx, input.paxId, a.id);
    const earlierAward = await liveAward(tx, input.paxId, a.id);
    let award = earlierAward?.e ?? null;
    let awarded = false;
    // Paid once: never while an award is live, and never again after an
    // organizer took it away. The unique claim index backs this up. The target
    // is the one in force on the amount's day. It never goes down from one day
    // to the next (targetDropProblem), so a sum below it stays below the target
    // of every later day, and no one is left past a target unpaid.
    const removed = !award && (await takenByOrganizer(tx, input.paxId, a.id));
    if (soFar >= rule.target && !award && !removed) {
      [award] = await tx
        .insert(ledgerEntry)
        .values({
          id: newId(),
          seasonId: s.id,
          paxId: input.paxId,
          activityId: a.id,
          ruleId: rule.id,
          kind: "credit",
          source: "evaluator",
          activityDate: input.day,
          points: rule.points,
          claimKey: claimKey({ paxId: input.paxId, activityId: a.id, aoId: null, period: "season", day: input.day, slot: 0 }),
          actor: EVALUATOR,
          requestId: `award:${entry.id}`,
        })
        .returning();
      awarded = true;
    }
    return { ok: true, entry, award, awarded, removed, soFar, target: rule.target, unit: a.unit, repeated: false };
  });
}

/**
 * Pass to `voidEntry` as `then`. When the voided row was an amount and the sum
 * is now below the target the award was paid at, voids the award too. That
 * target, not a later one, so a raise never takes back an award already
 * earned. The target never goes down from one day to the next, so a sum below
 * it is below every later day's target too.
 */
export const settleProgress: AfterVoid = async (tx, voided) => {
  if (voided.kind !== "progress" || !voided.activityId) return;
  const award = await liveAward(tx, voided.paxId, voided.activityId);
  if (!award || award.target === null) return;
  if ((await amountSoFar(tx, voided.paxId, voided.activityId)) >= award.target) return;
  await tx.insert(ledgerEntry).values({
    id: newId(),
    seasonId: award.e.seasonId, // the trigger copies the rest from the award
    paxId: award.e.paxId,
    kind: "void",
    source: "evaluator",
    activityDate: award.e.activityDate,
    points: 0,
    voidsId: award.e.id,
    note: "Below the target after an undo",
    actor: EVALUATOR,
    requestId: `unaward:${voided.id}:${award.e.id}`,
  });
};

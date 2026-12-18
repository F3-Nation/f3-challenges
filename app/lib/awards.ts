import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { activity, ao, ledgerEntry } from "@/db/schema";
import { periodKey } from "./claim-key";
import { addDays, CENTRAL, localToday, weekStart } from "./dates";
import { newId } from "./ids";
import { creditIn, lockPax, notVoided, ruleOn, type AfterVoid, type LedgerRow } from "./ledger";
import { settleProgress } from "./progress";

// The 6 Pack, the Gauntlet and the Modified Gauntlet, worked out from a PAX's
// live posts. The pure functions read posts; evaluateAwardsIn writes what is
// missing through credit() and takes back only its own awards, and only when an
// undo took away a post one of them used. Organizers can still award by hand.

export const EVALUATOR = "system:awards";

export const SIX_PACK = "six-pack";
export const GAUNTLET = "gauntlet";
export const MODIFIED = "gauntlet-modified";
const SLUGS = [SIX_PACK, GAUNTLET, MODIFIED];

/** A live or undone credit for a line that counts toward 6 Pack days. */
export type Post = { day: string; aoId: string | null };

/** Monday to Saturday of the week that holds `day`. Sunday never counts. */
export function workDays(day: string): string[] {
  const monday = weekStart(day);
  return Array.from({ length: 6 }, (_, i) => addDays(monday, i));
}

/** The Saturday of every week with a post on each of Monday to Saturday, oldest first. */
export function sixPacks(rows: Post[]): string[] {
  const days = new Set(rows.map((r) => r.day));
  const weeks = [...new Set(rows.map((r) => weekStart(r.day)))].sort();
  return weeks.filter((w) => workDays(w).every((d) => days.has(d))).map((w) => addDays(w, 5));
}

/** How many of Monday to Saturday in the week that holds `today` have a post. */
export function daysThisWeek(rows: Post[], today: string): number {
  const days = new Set(rows.map((r) => r.day));
  return workDays(today).filter((d) => days.has(d)).length;
}

/**
 * The day the last AO on the list got its first post in `rows`, or null when an
 * AO has none. An empty list is never complete.
 */
function completedOn(rows: Post[], aoIds: string[]): string | null {
  if (aoIds.length === 0) return null;
  const first = new Map<string, string>();
  for (const r of rows) {
    if (!r.aoId) continue;
    const seen = first.get(r.aoId);
    if (!seen || r.day < seen) first.set(r.aoId, r.day);
  }
  let last = "";
  for (const id of aoIds) {
    const day = first.get(id);
    if (!day) return null;
    if (day > last) last = day;
  }
  return last;
}

const inMonth = (rows: Post[], month: string) => rows.filter((r) => r.day.startsWith(month));

/** Calendar months with a post at every Gauntlet AO, oldest first, with the day each was completed. */
export function gauntletMonths(rows: Post[], aoIds: string[]): { month: string; day: string }[] {
  const months = [...new Set(rows.map((r) => r.day.slice(0, 7)))].sort();
  return months.flatMap((month) => {
    const day = completedOn(inMonth(rows, month), aoIds);
    return day ? [{ month, day }] : [];
  });
}

/** The day the season's posts first covered every Gauntlet AO, or null. Rows are one season's. */
export function modifiedGauntlet(rows: Post[], aoIds: string[]): string | null {
  return completedOn(rows, aoIds);
}

/** How many Gauntlet AOs have a post in the month that holds `today`. */
export function aosThisMonth(rows: Post[], aoIds: string[], today: string): number {
  const list = new Set(aoIds);
  return new Set(inMonth(rows, today.slice(0, 7)).flatMap((r) => (r.aoId && list.has(r.aoId) ? [r.aoId] : []))).size;
}

/**
 * True when one of the slots an award needed (a day, or an AO) has no live post
 * now, and a post there was undone. A slot that never had a post, such as an AO
 * added to the list later, does not take an award back.
 */
export function lostToUndo(needed: string[], live: Set<string>, undone: Set<string>): boolean {
  return needed.some((slot) => !live.has(slot) && undone.has(slot));
}

const aoSet = (rows: Post[]) => new Set(rows.flatMap((r) => (r.aoId ? [r.aoId] : [])));

type AwardLine = { id: string; slug: string; published: boolean };
type LiveAward = Pick<LedgerRow, "id" | "seasonId" | "paxId" | "activityId" | "source" | "activityDate">;

export type AwardState = {
  lines: Map<string, AwardLine>;
  posts: Post[];
  undone: Post[];
  /** The AOs marked "Counts for the Gauntlet". */
  list: string[];
  awards: LiveAward[];
  /** Claim periods, "pax|activity|-|period", where an organizer voided an award. */
  takenByOrganizer: Set<string>;
};

/** The claim key without its slot: what one award per period uses up. */
const periodOf = (key: string) => key.split("|").slice(0, 4).join("|");

/**
 * Everything the evaluator reads for one PAX in one season. One query at a
 * time: inside a transaction they share one connection.
 */
export async function loadAwardState(db: Db | Tx, paxId: string, seasonId: string): Promise<AwardState> {
  const lines = await db
    .select({ id: activity.id, slug: activity.slug, status: activity.status })
    .from(activity)
    .where(and(eq(activity.seasonId, seasonId), eq(activity.kind, "award"), inArray(activity.slug, SLUGS)));
  const posts = await db
    .select({ day: ledgerEntry.activityDate, aoId: ledgerEntry.aoId, live: sql<boolean>`${notVoided}` })
    .from(ledgerEntry)
    .innerJoin(activity, and(eq(activity.id, ledgerEntry.activityId), eq(activity.isPost, true)))
    .where(and(eq(ledgerEntry.paxId, paxId), eq(ledgerEntry.seasonId, seasonId), eq(ledgerEntry.kind, "credit")));
  const list = await db.select({ id: ao.id }).from(ao).where(eq(ao.inGauntlet, true));
  const awardRows = await db
    .select({
      id: ledgerEntry.id,
      seasonId: ledgerEntry.seasonId,
      paxId: ledgerEntry.paxId,
      activityId: ledgerEntry.activityId,
      source: ledgerEntry.source,
      activityDate: ledgerEntry.activityDate,
      kind: ledgerEntry.kind,
      claimKey: ledgerEntry.claimKey,
      live: sql<boolean>`${notVoided}`,
    })
    .from(ledgerEntry)
    .innerJoin(activity, eq(activity.id, ledgerEntry.activityId))
    .where(
      and(
        eq(ledgerEntry.paxId, paxId),
        eq(ledgerEntry.seasonId, seasonId),
        eq(activity.kind, "award"),
        inArray(activity.slug, SLUGS),
        inArray(ledgerEntry.kind, ["credit", "void"]),
      ),
    );
  return {
    lines: new Map(lines.map((l) => [l.slug, { id: l.id, slug: l.slug, published: l.status === "published" }])),
    posts: posts.filter((p) => p.live).map(({ day, aoId }) => ({ day, aoId })),
    undone: posts.filter((p) => !p.live).map(({ day, aoId }) => ({ day, aoId })),
    list: list.map((r) => r.id),
    awards: awardRows.filter((r) => r.kind === "credit" && r.live),
    // The trigger copies the award's claim key onto its void. Phase 9's rule:
    // an award an organizer voids is never paid again by the evaluator.
    takenByOrganizer: new Set(
      awardRows.filter((r) => r.kind === "void" && r.source === "organizer" && r.claimKey).map((r) => periodOf(r.claimKey!)),
    ),
  };
}

/** Whether an organizer voided this line's award for the period that holds `day`. */
async function organizerTook(db: Db | Tx, state: AwardState, paxId: string, activityId: string, day: string) {
  const rule = await ruleOn(db, activityId, day);
  if (!rule) return false;
  return state.takenByOrganizer.has([paxId, activityId, "-", periodKey(rule.capPeriod, day)].join("|"));
}

/**
 * The Gauntlet month the evaluator would pay now, or null: the first complete
 * month, while no Gauntlet is live and no organizer took one back.
 */
async function gauntletDue(db: Db | Tx, state: AwardState, paxId: string, live: LiveAward[]) {
  const line = state.lines.get(GAUNTLET);
  if (!line?.published || live.some((a) => a.activityId === line.id)) return null;
  const [first] = gauntletMonths(state.posts, state.list);
  if (!first || (await organizerTook(db, state, paxId, line.id, first.day))) return null;
  return first;
}

/** A hand-made award is anything an organizer or an import wrote. */
const byHand = (a: LiveAward) => a.source !== "evaluator";

/**
 * A finished Gauntlet month that is not paid because a Modified Gauntlet given
 * by hand is live. The evaluator never voids a hand-made award and never pays
 * the Gauntlet on top of the Modified, so an organizer decides.
 */
export async function gauntletWaiting(db: Db, paxId: string, seasonId: string): Promise<{ month: string } | null> {
  const state = await loadAwardState(db, paxId, seasonId);
  const modified = state.lines.get(MODIFIED);
  if (!modified || !state.awards.some((a) => a.activityId === modified.id && byHand(a))) return null;
  const due = await gauntletDue(db, state, paxId, state.awards);
  return due ? { month: due.month } : null;
}

export type AwardChanges = { paid: LedgerRow[]; voided: LiveAward[]; held: number };

/** The evaluator's void of its own award. The trigger copies the rest from the award. */
async function unaward(tx: Tx, award: LiveAward, note: string): Promise<boolean> {
  const [row] = await tx
    .insert(ledgerEntry)
    .values({
      id: newId(),
      seasonId: award.seasonId,
      paxId: award.paxId,
      kind: "void",
      source: "evaluator",
      activityDate: award.activityDate,
      points: 0,
      voidsId: award.id,
      note,
      actor: EVALUATOR,
      requestId: `unaward:${award.id}`,
    })
    .onConflictDoNothing()
    .returning({ id: ledgerEntry.id });
  return !!row;
}

/**
 * Pays what is missing and takes back what an undo broke, for one PAX in one
 * season, under that PAX's lock in the caller's transaction. A log, an undo and
 * the daily run can all call it; the lock keeps them from paying twice.
 */
export async function evaluateAwardsIn(tx: Tx, paxId: string, seasonId: string, now = new Date()): Promise<AwardChanges> {
  await lockPax(tx, paxId);
  const state = await loadAwardState(tx, paxId, seasonId);
  const out: AwardChanges = { paid: [], voided: [], held: 0 };
  if (state.lines.size === 0) return out;

  let live = state.awards;
  const takeBack = async (award: LiveAward, note: string) => {
    if (await unaward(tx, award, note)) {
      out.voided.push(award);
      live = live.filter((a) => a.id !== award.id);
    }
  };
  const pay = async (activityId: string, day: string) => {
    const result = await creditIn(
      tx,
      { paxId, activityId, day, source: "evaluator", actor: EVALUATOR, requestId: `awards:${newId()}` },
      now,
    );
    if (result.ok && !result.repeated) {
      out.paid.push(result.entry);
      live = [...live, result.entry];
    }
    return result;
  };
  const evaluatorAwards = (line: AwardLine | undefined) =>
    line ? live.filter((a) => a.activityId === line.id && !byHand(a)) : [];

  // 6 Pack: one a week, dated the Saturday. The rule's caps stop it at two.
  const six = state.lines.get(SIX_PACK);
  if (six) {
    const liveDays = new Set(state.posts.map((p) => p.day));
    const undoneDays = new Set(state.undone.map((p) => p.day));
    for (const award of evaluatorAwards(six))
      if (lostToUndo(workDays(award.activityDate), liveDays, undoneDays))
        await takeBack(award, "A post this 6 Pack used was undone.");
    if (six.published) {
      for (const saturday of sixPacks(state.posts)) {
        const week = weekStart(saturday);
        // One a week, never on top of one an organizer gave by hand.
        if (live.some((a) => a.activityId === six.id && weekStart(a.activityDate) === week)) continue;
        if (await organizerTook(tx, state, paxId, six.id, saturday)) continue;
        const result = await pay(six.id, saturday);
        if (!result.ok && result.reason.startsWith("Limit reached")) break;
      }
    }
  }

  // Gauntlet and Modified Gauntlet: one of the two, the best.
  const gauntlet = state.lines.get(GAUNTLET);
  const modified = state.lines.get(MODIFIED);
  for (const award of evaluatorAwards(gauntlet)) {
    const month = award.activityDate.slice(0, 7);
    if (lostToUndo(state.list, aoSet(inMonth(state.posts, month)), aoSet(inMonth(state.undone, month))))
      await takeBack(award, "A post this Gauntlet used was undone.");
  }
  for (const award of evaluatorAwards(modified))
    if (lostToUndo(state.list, aoSet(state.posts), aoSet(state.undone)))
      await takeBack(award, "A post this Modified Gauntlet used was undone.");

  const due = await gauntletDue(tx, state, paxId, live);
  if (due && gauntlet) {
    if (modified && live.some((a) => a.activityId === modified.id && byHand(a))) out.held++;
    else await pay(gauntlet.id, due.day);
  }
  if (gauntlet && live.some((a) => a.activityId === gauntlet.id)) {
    // A Gauntlet landed: the Modified is not paid on top of it.
    for (const award of evaluatorAwards(modified)) await takeBack(award, "Replaced by the Gauntlet.");
  } else if (modified?.published && !live.some((a) => a.activityId === modified.id)) {
    const day = modifiedGauntlet(state.posts, state.list);
    if (day && !(await organizerTook(tx, state, paxId, modified.id, day))) await pay(modified.id, day);
  }
  return out;
}

/** evaluateAwardsIn in a transaction of its own. */
export function evaluateAwards(db: Db, paxId: string, seasonId: string, now = new Date()): Promise<AwardChanges> {
  return db.transaction((tx) => evaluateAwardsIn(tx, paxId, seasonId, now));
}

/**
 * After a log: the log stands even if this fails, and the daily run catches up.
 * The message names no PAX.
 */
export async function evaluateAwardsAfterLog(db: Db, paxId: string, seasonId: string): Promise<AwardChanges | null> {
  try {
    return await evaluateAwards(db, paxId, seasonId);
  } catch (e) {
    console.error(`Awards after a log: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

export type EveryoneResult = { pax: number; paid: number; voided: number; held: number; failed: number };

/**
 * Every PAX with a row in the season, one transaction each, so one failure
 * leaves the rest paid. The answer holds counts only.
 */
export async function evaluateEveryone(db: Db, seasonId: string, now = new Date()): Promise<EveryoneResult> {
  const ids = await db
    .selectDistinct({ paxId: ledgerEntry.paxId })
    .from(ledgerEntry)
    .where(eq(ledgerEntry.seasonId, seasonId));
  const sum: EveryoneResult = { pax: ids.length, paid: 0, voided: 0, held: 0, failed: 0 };
  for (const { paxId } of ids) {
    try {
      const r = await evaluateAwards(db, paxId, seasonId, now);
      sum.paid += r.paid.length;
      sum.voided += r.voided.length;
      sum.held += r.held;
    } catch (e) {
      sum.failed++;
      console.error(`Awards for one PAX: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return sum;
}

/** Pass to voidEntry as part of `then`: an undo of a post or an award settles the awards in the same transaction. */
export async function settleAwards(tx: Tx, voided: LedgerRow): Promise<void> {
  if (voided.kind !== "credit") return;
  await evaluateAwardsIn(tx, voided.paxId, voided.seasonId);
}

export type AwardProgress = {
  /** Days with a post, Monday to Saturday of this week, when the 6 Pack is open. */
  week: number | null;
  /** Gauntlet AOs with a post this month, and how many are on the list. Null when the Gauntlet is not open. */
  month: { aos: number; of: number } | null;
};

/** What /me shows under the total. */
export async function awardProgress(db: Db, paxId: string, seasonId: string, today: string): Promise<AwardProgress> {
  const state = await loadAwardState(db, paxId, seasonId);
  return {
    week: state.lines.get(SIX_PACK)?.published ? daysThisWeek(state.posts, today) : null,
    month: state.lines.get(GAUNTLET)?.published
      ? { aos: aosThisMonth(state.posts, state.list, today), of: state.list.length }
      : null,
  };
}

/** Pass to voidEntry as `then`: a counter's award and the posts' awards settle with the void. */
export const settleVoid: AfterVoid = async (tx, voided) => {
  await settleProgress(tx, voided);
  await settleAwards(tx, voided);
};

export const GAUNTLET_LIST_RULE =
  "The Gauntlet list changes on the first of a month only (Central time), so everyone works to the same list all month. Change it on the 1st.";

/**
 * Whether the Gauntlet list may change today. "The first of a month" is the
 * whole calendar day in Central time, midnight to midnight. Before the season
 * opens no month is under way, so the list may change any day.
 */
export function gauntletListOpen(now: Date, season: { startsOn: string } | undefined): boolean {
  const today = localToday(CENTRAL, now);
  return !season || today < season.startsOn || today.endsWith("-01");
}

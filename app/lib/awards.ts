import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { activity, ao, gauntletMonth, ledgerEntry, season } from "@/db/schema";
import { periodKey } from "./claim-key";
import { addDays, CENTRAL, localToday, weekStart } from "./dates";
import { newId } from "./ids";
import { creditIn, lockPax, notVoided, ruleOn, type LedgerRow } from "./ledger";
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

/** One season month's Gauntlet list: the AOs that month is judged against. */
export type MonthList = { month: string; aoIds: string[] };

/**
 * Months with a post at every AO on that month's own locked list, oldest
 * first, with the day each was completed and the list it used. A month with
 * no list, or an empty one, is never complete.
 */
export function gauntletMonths(rows: Post[], lists: MonthList[]): { month: string; day: string; aoIds: string[] }[] {
  return lists.flatMap(({ month, aoIds }) => {
    const day = completedOn(inMonth(rows, month), aoIds);
    return day ? [{ month, day, aoIds }] : [];
  });
}

/**
 * The day the season's posts first covered every AO on `aoIds`, or null. Rows
 * are one season's. The evaluator passes the latest locked month's list.
 */
export function modifiedGauntlet(rows: Post[], aoIds: string[]): string | null {
  return completedOn(rows, aoIds);
}

/** "2027-01" to "2027-03" for a season from 1.1 to 3.31. */
export function seasonMonths(s: { startsOn: string; endsOn: string }): string[] {
  const months: string[] = [];
  for (let m = s.startsOn.slice(0, 7); m <= s.endsOn.slice(0, 7); ) {
    months.push(m);
    const next = new Date(`${m}-01T00:00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    m = next.toISOString().slice(0, 7);
  }
  return months;
}

/**
 * The day a month's Gauntlet list is set on: its 1st, or the season's first
 * day when the season opens later in that month. The list locks at the end of
 * that day, Central time, so a list set before the season counts for the
 * first month.
 */
export const listDay = (month: string, startsOn: string) => [`${month}-01`, startsOn].sort()[1];

/** Season months whose list has locked by `today` (Central): their list day has ended. */
export function lockedMonths(s: { startsOn: string; endsOn: string }, today: string): string[] {
  return seasonMonths(s).filter((m) => listDay(m, s.startsOn) < today);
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

type AwardLine = { id: string; published: boolean };
type LiveAward = Pick<
  LedgerRow,
  "id" | "seasonId" | "paxId" | "activityId" | "source" | "activityDate" | "points" | "gauntletAos"
> & { slug: string };

type SeasonDates = { id: string; startsOn: string; endsOn: string };

export type AwardState = {
  lines: Map<string, AwardLine>;
  posts: Post[];
  undone: Post[];
  /** Each locked month's Gauntlet list, oldest first. */
  lists: MonthList[];
  /** The list as it stands now, for a month that has not locked yet. */
  current: string[];
  awards: LiveAward[];
  /** Claim periods, "pax|activity|-|period", where an organizer voided an award. */
  takenByOrganizer: Set<string>;
};

/** The claim key without its slot: what one award per period uses up. */
const periodOf = (key: string) => key.split("|").slice(0, 4).join("|");

/** The Gauntlet list now: AOs marked "Counts for the Gauntlet" and switched on. */
async function currentList(db: Db | Tx): Promise<string[]> {
  const rows = await db
    .select({ id: ao.id })
    .from(ao)
    .where(and(eq(ao.inGauntlet, true), eq(ao.active, true)))
    .orderBy(asc(ao.id));
  return rows.map((r) => r.id);
}

async function seasonDates(db: Db | Tx, seasonId: string): Promise<SeasonDates | undefined> {
  const [s] = await db
    .select({ id: season.id, startsOn: season.startsOn, endsOn: season.endsOn })
    .from(season)
    .where(eq(season.id, seasonId));
  return s;
}

/**
 * Writes the list of every season month whose list day has ended and that
 * has no list yet, from the list as it stands now. The AO page calls it in the
 * same transaction before it saves any change, so what it writes is always the
 * list at the end of that month's list day, whether or not a log or the cron
 * ran in between. The evaluator calls it too. A written month never changes.
 */
export async function lockGauntletMonths(db: Db | Tx, s: SeasonDates, now = new Date()): Promise<void> {
  const due = lockedMonths(s, localToday(CENTRAL, now));
  if (!due.length) return;
  const have = await db.select({ month: gauntletMonth.month }).from(gauntletMonth).where(eq(gauntletMonth.seasonId, s.id));
  const missing = due.filter((m) => !have.some((h) => h.month === m));
  if (!missing.length) return;
  const aoIds = await currentList(db);
  await db
    .insert(gauntletMonth)
    .values(missing.map((month) => ({ seasonId: s.id, month, aoIds })))
    .onConflictDoNothing();
}

/**
 * Everything the evaluator reads for one PAX in one season. One query at a
 * time: inside a transaction they share one connection. A month that has
 * locked but is not written yet reads the list as it stands now: nothing can
 * change the list without writing the lock first.
 */
export async function loadAwardState(db: Db | Tx, paxId: string, s: SeasonDates, now = new Date()): Promise<AwardState> {
  const seasonId = s.id;
  const lines = await db
    .select({ id: activity.id, slug: activity.slug, status: activity.status })
    .from(activity)
    .where(and(eq(activity.seasonId, seasonId), eq(activity.kind, "award"), inArray(activity.slug, SLUGS)));
  const posts = await db
    .select({ day: ledgerEntry.activityDate, aoId: ledgerEntry.aoId, live: sql<boolean>`${notVoided}` })
    .from(ledgerEntry)
    .innerJoin(activity, and(eq(activity.id, ledgerEntry.activityId), eq(activity.isPost, true)))
    .where(and(eq(ledgerEntry.paxId, paxId), eq(ledgerEntry.seasonId, seasonId), eq(ledgerEntry.kind, "credit")));
  const current = await currentList(db);
  const written = await db
    .select({ month: gauntletMonth.month, aoIds: gauntletMonth.aoIds })
    .from(gauntletMonth)
    .where(eq(gauntletMonth.seasonId, seasonId));
  const lists = lockedMonths(s, localToday(CENTRAL, now)).map((month) => ({
    month,
    aoIds: written.find((w) => w.month === month)?.aoIds ?? current,
  }));
  const awardRows = await db
    .select({
      id: ledgerEntry.id,
      seasonId: ledgerEntry.seasonId,
      paxId: ledgerEntry.paxId,
      activityId: ledgerEntry.activityId,
      source: ledgerEntry.source,
      activityDate: ledgerEntry.activityDate,
      points: ledgerEntry.points,
      gauntletAos: ledgerEntry.gauntletAos,
      slug: activity.slug,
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
    lines: new Map(lines.map((l) => [l.slug, { id: l.id, published: l.status === "published" }])),
    posts: posts.filter((p) => p.live).map(({ day, aoId }) => ({ day, aoId })),
    undone: posts.filter((p) => !p.live).map(({ day, aoId }) => ({ day, aoId })),
    lists,
    current,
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
 * The Gauntlet month the evaluator would pay now, or null: the first month
 * complete against its own locked list, while no Gauntlet is live and no
 * organizer took one back.
 */
async function gauntletDue(db: Db | Tx, state: AwardState, paxId: string, live: LiveAward[]) {
  const line = state.lines.get(GAUNTLET);
  if (!line?.published || live.some((a) => a.activityId === line.id)) return null;
  const [first] = gauntletMonths(state.posts, state.lists);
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
  const s = await seasonDates(db, seasonId);
  if (!s) return null;
  const state = await loadAwardState(db, paxId, s);
  const modified = state.lines.get(MODIFIED);
  if (!modified || !state.awards.some((a) => a.activityId === modified.id && byHand(a))) return null;
  const due = await gauntletDue(db, state, paxId, state.awards);
  return due ? { month: due.month } : null;
}

/**
 * The AOs still to post at for the season-long Gauntlet, A to Z, judged against
 * the list the evaluator uses. Null when there is nothing to go for: no AOs on
 * the list, the season over, or a Gauntlet or Modified Gauntlet already live.
 */
export async function gauntletToGo(
  db: Db,
  paxId: string,
  seasonId: string,
  now = new Date(),
): Promise<{ name: string }[] | null> {
  const s = await seasonDates(db, seasonId);
  if (!s || localToday(CENTRAL, now) > s.endsOn) return null;
  const state = await loadAwardState(db, paxId, s, now);
  if (state.awards.some((a) => a.slug === GAUNTLET || a.slug === MODIFIED)) return null;
  const list = state.lists.at(-1)?.aoIds ?? state.current;
  if (list.length === 0) return null;
  const posted = aoSet(state.posts);
  return db
    .select({ name: ao.name })
    .from(ao)
    .where(inArray(ao.id, list.filter((id) => !posted.has(id))))
    .orderBy(asc(ao.name));
}

export type PaidAward = LedgerRow & { slug: string };
/** `replaced`: a Modified the Gauntlet replaced, rather than one an undo broke. */
export type VoidedAward = LiveAward & { replaced: boolean };
export type AwardChanges = { paid: PaidAward[]; voided: VoidedAward[]; held: number };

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
  const out: AwardChanges = { paid: [], voided: [], held: 0 };
  const s = await seasonDates(tx, seasonId);
  if (!s) return out;
  await lockGauntletMonths(tx, s, now);
  const state = await loadAwardState(tx, paxId, s, now);
  if (state.lines.size === 0) return out;

  let live = state.awards;
  const takeBack = async (award: LiveAward, note: string, replaced = false) => {
    if (await unaward(tx, award, note)) {
      out.voided.push({ ...award, replaced });
      live = live.filter((a) => a.id !== award.id);
    }
  };
  const pay = async (slug: string, activityId: string, day: string, gauntletAos?: string[]) => {
    const result = await creditIn(
      tx,
      { paxId, activityId, day, gauntletAos, source: "evaluator", actor: EVALUATOR, requestId: `awards:${newId()}` },
      now,
    );
    if (result.ok && !result.repeated) {
      const entry = { ...result.entry, slug };
      out.paid.push(entry);
      live = [...live, entry];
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
        const result = await pay(SIX_PACK, six.id, saturday);
        if (!result.ok && result.reason.startsWith("Limit reached")) break;
      }
    }
  }

  // Gauntlet and Modified Gauntlet: one of the two, the best. Each paid one
  // keeps the AOs it was judged against, and a takeback checks those only, so
  // a list change never takes it back.
  const gauntlet = state.lines.get(GAUNTLET);
  const modified = state.lines.get(MODIFIED);
  for (const award of evaluatorAwards(gauntlet)) {
    const month = award.activityDate.slice(0, 7);
    const used = award.gauntletAos ?? state.lists.find((l) => l.month === month)?.aoIds ?? [];
    if (lostToUndo(used, aoSet(inMonth(state.posts, month)), aoSet(inMonth(state.undone, month))))
      await takeBack(award, "A post this Gauntlet used was undone.");
  }
  for (const award of evaluatorAwards(modified))
    if (lostToUndo(award.gauntletAos ?? [], aoSet(state.posts), aoSet(state.undone)))
      await takeBack(award, "A post this Modified Gauntlet used was undone.");

  const due = await gauntletDue(tx, state, paxId, live);
  if (due && gauntlet) {
    if (modified && live.some((a) => a.activityId === modified.id && byHand(a))) out.held++;
    else await pay(GAUNTLET, gauntlet.id, due.day, due.aoIds);
  }
  if (gauntlet && live.some((a) => a.activityId === gauntlet.id)) {
    // A Gauntlet landed: the Modified is not paid on top of it.
    for (const award of evaluatorAwards(modified)) await takeBack(award, "Replaced by the Gauntlet.", true);
  } else if (modified?.published && !live.some((a) => a.activityId === modified.id)) {
    // The Modified is judged against the latest locked month's list.
    const latest = state.lists.at(-1)?.aoIds ?? [];
    const day = modifiedGauntlet(state.posts, latest);
    if (day && !(await organizerTook(tx, state, paxId, modified.id, day))) await pay(MODIFIED, modified.id, day, latest);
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
export async function settleAwards(tx: Tx, voided: LedgerRow): Promise<AwardChanges | null> {
  if (voided.kind !== "credit") return null;
  return evaluateAwardsIn(tx, voided.paxId, voided.seasonId);
}

/**
 * Pass to voidEntry as `then`: a counter's award and the posts' awards settle
 * with the void. It answers what the awards changed, for the notice.
 */
export async function settleVoid(tx: Tx, voided: LedgerRow): Promise<AwardChanges | null> {
  await settleProgress(tx, voided);
  return settleAwards(tx, voided);
}

class Preview extends Error {}

/**
 * What voiding this row now would change in the awards: what the evaluator
 * would take back and what it would pay in its place. It brings the awards up
 * to date first, so only what the void itself moves is in the answer, then
 * writes the void and runs the evaluator again, in a transaction it always
 * rolls back.
 */
export async function voidPreview(db: Db, entryId: string): Promise<Pick<AwardChanges, "paid" | "voided">> {
  let changes: Pick<AwardChanges, "paid" | "voided"> = { paid: [], voided: [] };
  try {
    await db.transaction(async (tx) => {
      const [row] = await tx.select().from(ledgerEntry).where(eq(ledgerEntry.id, entryId));
      if (!row || row.kind !== "credit") throw new Preview();
      await evaluateAwardsIn(tx, row.paxId, row.seasonId);
      const [written] = await tx
        .insert(ledgerEntry)
        .values({
          id: newId(),
          seasonId: row.seasonId,
          paxId: row.paxId,
          kind: "void",
          source: "organizer",
          activityDate: row.activityDate,
          points: 0,
          voidsId: row.id,
          actor: "system:preview",
          requestId: `preview:${newId()}`,
        })
        .onConflictDoNothing()
        .returning({ id: ledgerEntry.id });
      if (written) changes = await evaluateAwardsIn(tx, row.paxId, row.seasonId);
      throw new Preview();
    });
  } catch (e) {
    if (!(e instanceof Preview)) throw e;
  }
  return { paid: changes.paid, voided: changes.voided };
}

/** Whether voiding this row could take back this award: it is the award, or a post in a slot the award used. */
function usesRow(award: LiveAward, row: { id: string; day: string; aoId: string | null }): boolean {
  if (award.id === row.id) return true;
  if (award.slug === SIX_PACK) return workDays(award.activityDate).includes(row.day);
  if (!row.aoId || !award.gauntletAos?.includes(row.aoId)) return false;
  return award.slug === MODIFIED || row.day.slice(0, 7) === award.activityDate.slice(0, 7);
}

/**
 * For the PAX page: what voiding each row would do to the awards, by row id,
 * only where an award would change. Only an award the evaluator paid, or a post
 * one of them used, can move one, so only those rows are tried.
 */
export async function voidPreviews(
  db: Db,
  paxId: string,
  seasonId: string,
  rows: { id: string; day: string; aoId: string | null; kind: string; canVoid: boolean }[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const s = await seasonDates(db, seasonId);
  if (!s) return out;
  const paid = (await loadAwardState(db, paxId, s)).awards.filter((a) => !byHand(a));
  for (const row of rows) {
    if (!row.canVoid || row.kind !== "credit" || !paid.some((a) => usesRow(a, row))) continue;
    const text = voidText(await voidPreview(db, row.id), "will");
    if (text) out.set(row.id, text);
  }
  return out;
}

/** "2027-01-04" as "1.4". */
const dot = (day: string) => `${Number(day.slice(5, 7))}.${Number(day.slice(8, 10))}`;

/** "6 Pack for the week of 1.4", "Gauntlet" or "Modified Gauntlet". */
export function awardName(a: { slug: string; activityDate: string }): string {
  if (a.slug === SIX_PACK) return `6 Pack for the week of ${dot(weekStart(a.activityDate))}`;
  return a.slug === GAUNTLET ? "Gauntlet" : "Modified Gauntlet";
}

const pointsOf = (rows: { points: number }[]) => rows.reduce((n, r) => n + r.points, 0);
const signed = (n: number) => `${n >= 0 ? "+" : ""}${n}`;

/** What the awards a log paid or took back moved the total by: paid minus taken back. */
export const awardNet = (changes: Pick<AwardChanges, "paid" | "voided"> | null) =>
  changes ? pointsOf(changes.paid) - pointsOf(changes.voided) : 0;

/**
 * What a log or undo notice says about awards, or undefined when none moved.
 * `own` is what the tap itself moved, so the net change adds up to the total's.
 */
export function awardsNotice(changes: Pick<AwardChanges, "paid" | "voided">, own: number): string | undefined {
  const gauntletPaid = changes.paid.some((p) => p.slug === GAUNTLET);
  const parts = changes.paid.map((p) => {
    const swaps = p.slug === GAUNTLET ? changes.voided.filter((v) => v.replaced) : [];
    return `Award: ${awardName(p)}, +${p.points}${swaps.map((v) => `, replaces the ${awardName(v)} (-${v.points})`).join("")}.`;
  });
  for (const v of changes.voided)
    if (!v.replaced || !gauntletPaid) parts.push(`${awardName(v)} taken back (-${v.points}).`);
  if (!parts.length) return undefined;
  if (changes.voided.length) parts.push(`Net ${signed(own + awardNet(changes))}.`);
  return parts.join(" ");
}

/** "the Gauntlet", or "their 6 Pack for the week of 1.4". */
const theAward = (a: { slug: string; activityDate: string }) => `${a.slug === SIX_PACK ? "their" : "the"} ${awardName(a)}`;
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

/**
 * The awards the evaluator pays in place of one an organizer voids, as a
 * sentence: "The Modified Gauntlet (+5) will pay instead, since this PAX
 * earned it." and how to stop it.
 */
export function insteadText(paid: Pick<PaidAward, "slug" | "activityDate" | "points">[], when: "will" | "did"): string | undefined {
  if (!paid.length) return undefined;
  const names = paid.map((p, i) => {
    const name = `${theAward(p)} (+${p.points})`;
    return i === 0 ? capital(name) : name;
  });
  const [it, award] = paid.length === 1 ? ["it", "that award"] : ["them", "those awards"];
  return `${names.join(" and ")} ${when === "will" ? "will pay" : "paid"} instead, since this PAX earned ${it}. To stop ${it}, void ${award} too, or void the posts ${it === "it" ? "it uses" : "they use"}.`;
}

/**
 * What an organizer's void does to the awards, or undefined when none moves:
 * what is taken back first, then what pays in its place. "will" is the
 * warning before the void, "did" the answer after it.
 */
export function voidText(changes: Pick<AwardChanges, "paid" | "voided">, when: "will" | "did"): string | undefined {
  const gone = changes.voided.map((v) =>
    when === "will" ? `${capital(theAward(v))} (-${v.points}) will be taken back.` : `${awardName(v)} taken back (-${v.points}).`,
  );
  return [...gone, insteadText(changes.paid, when)].filter(Boolean).join(" ") || undefined;
}

export type AwardProgress = {
  /** "6 Pack: 4 of 6 days logged this week, Monday to Saturday", or null when the 6 Pack is not open. */
  sixPack: string | null;
  /** "Gauntlet: 2 of 3 AOs this month", or null when the Gauntlet is not open. */
  gauntlet: string | null;
};

/** "2027-02" as "February". */
export const monthName = (month: string) =>
  new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));

/**
 * The 6 Pack line on a Sunday, which never counts: how the week that ended
 * Saturday went, if it was in the season, and whether the week that starts
 * tomorrow can make a 6 Pack.
 */
export function sundaySixPack(days: number, today: string, s: { startsOn: string; endsOn: string }): string {
  const ended = weekStart(today);
  const next = addDays(today, 1);
  const said = ended >= s.startsOn ? [`The week ended Saturday with ${days} of 6 days.`] : [];
  if (next < s.startsOn) said.push(`The season starts ${dot(s.startsOn)}, so next week cannot make a 6 Pack.`);
  else if (next > s.endsOn) {
    // The season's last day: nothing to say about next week.
    if (!said.length) said.push("The season ends today.");
  } else if (addDays(next, 5) > s.endsOn) said.push(`The season ends ${dot(s.endsOn)}, so its last week cannot make a 6 Pack.`);
  else said.push(said.length ? "A new week starts tomorrow." : "The first full week starts tomorrow.");
  const text = said.join(" ");
  return `6 Pack: ${text[0].toLowerCase()}${text.slice(1)}`;
}

/**
 * The 6 Pack and Gauntlet lines under Season goals on /log. On a Sunday the 6 Pack line says how the
 * week that just ended went: Sunday never counts, and Monday starts the next.
 * On a month's list day the Gauntlet list can still change, so its line says
 * the month is worked out from tomorrow.
 */
export async function awardProgress(db: Db, paxId: string, seasonId: string, today: string, now = new Date()): Promise<AwardProgress> {
  const s = await seasonDates(db, seasonId);
  if (!s) return { sixPack: null, gauntlet: null };
  const state = await loadAwardState(db, paxId, s, now);
  const liveOf = (line: AwardLine) => state.awards.filter((a) => a.activityId === line.id).length;

  const six = state.lines.get(SIX_PACK);
  let sixPack: string | null = null;
  if (six?.published) {
    const days = daysThisWeek(state.posts, today);
    const monday = weekStart(today);
    const cap = (await ruleOn(db, six.id, [today, s.startsOn].sort()[1]))?.seasonCap ?? null;
    if (cap !== null && liveOf(six) >= cap) sixPack = `6 Pack: ${cap === 2 ? "both" : `all ${cap}`} earned this season.`;
    else if (new Date(`${today}T00:00:00Z`).getUTCDay() === 0) sixPack = sundaySixPack(days, today, s);
    else if (monday < s.startsOn) sixPack = `6 Pack: the season starts ${dot(s.startsOn)}, so this week cannot make a 6 Pack.`;
    else if (addDays(monday, 5) > s.endsOn) sixPack = `6 Pack: the season ends ${dot(s.endsOn)}, so this week cannot make a 6 Pack.`;
    else sixPack = `6 Pack: ${days} of 6 days logged this week, Monday to Saturday`;
  }

  const gauntletLine = state.lines.get(GAUNTLET);
  let gauntlet: string | null = null;
  if (gauntletLine?.published) {
    const month = today.slice(0, 7);
    const locked = state.lists.find((l) => l.month === month);
    const list = locked?.aoIds ?? state.current;
    if (liveOf(gauntletLine) > 0) gauntlet = "Gauntlet: earned this season.";
    else if (list.length > 0 && today === listDay(month, s.startsOn))
      gauntlet = `Gauntlet: ${aosThisMonth(state.posts, list, today)} of ${list.length} AOs so far. Organizers can change the list until midnight, so this month's Gauntlet is worked out from tomorrow.`;
    else if (list.length > 0) gauntlet = `Gauntlet: ${aosThisMonth(state.posts, list, today)} of ${list.length} AOs this month`;
    else if (locked) gauntlet = `Gauntlet: no AOs were picked for ${monthName(month)}, so no Gauntlet this month.`;
    else gauntlet = "Gauntlet: organizers have not picked its AOs yet.";
  }
  return { sixPack, gauntlet };
}

export const GAUNTLET_LIST_RULE =
  "The Gauntlet list changes on the first of a month only (Central time). Changes on the 1st apply to that month; the list locks at the end of the 1st.";

/** The refusal for a list change on any other day. The box goes back to its saved state. */
export const GAUNTLET_LIST_REFUSED = `${GAUNTLET_LIST_RULE} Nothing was saved.`;

/**
 * Whether the Gauntlet list may change today. "The first of a month" is the
 * whole calendar day in Central time, midnight to midnight. Before the season
 * opens no month is under way, so the list may change any day.
 */
export function gauntletListOpen(now: Date, season: { startsOn: string } | undefined): boolean {
  const today = localToday(CENTRAL, now);
  return !season || today < season.startsOn || today.endsWith("-01");
}

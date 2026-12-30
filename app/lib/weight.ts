// A PAX's own weights on a line that tracks them. This is the only file that
// reads a weight from `weigh_in`: every query here names one PAX, and only the log page and
// its actions call it, with the PAX from the cookie. Never add weights to a
// view of another PAX, an organizer page, a note, a log message or an export.
//
// The line stays a one-tap claim. A weight that reaches the goal writes that
// same claim, so a tap and the weights can never both pay.
import { and, asc, desc, eq, isNotNull } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { activity, ledgerEntry, season, weighIn } from "@/db/schema";
import { addDays, editableWindow, localToday } from "./dates";
import { newId } from "./ids";
import { creditIn, entryProblem, lockPax, LOGGING_CLOSED, notVoided, ruleOn } from "./ledger";
import { longDay } from "./log-lines";
import { awardTakenBy } from "./progress";
import { POUNDS_MESSAGE, poundsLost, poundsOf, START_DAYS, startFixed, type WeightLine } from "./weight-checks";

export const EVALUATOR = "system:weight";

type SeasonRow = typeof season.$inferSelect;
type ActivityRow = typeof activity.$inferSelect;

export type WeightResult =
  | { ok: true; seasonId: string; goal: number; lost: number; /** What this save paid, or took back as a negative number. */ points: number }
  | { ok: false; reason: string };

/** Thrown to undo the save, with the message for the PAX. */
class Refused extends Error {}

const NOT_HERE = "Weights are not tracked for this one.";

/** The first and last day of the line, and the last day its starting weight may change. */
function daysOf(a: ActivityRow, s: SeasonRow) {
  const opens = a.startsOn ?? s.startsOn;
  return { opens, closes: a.endsOn ?? s.endsOn, startLastDay: addDays(opens, START_DAYS - 1) };
}

/** Oldest day first. */
async function weightsOf(tx: Tx | Db, paxId: string, activityId: string) {
  const rows = await tx
    .select({ isStart: weighIn.isStart, day: weighIn.day, pounds: weighIn.pounds })
    .from(weighIn)
    .where(and(eq(weighIn.paxId, paxId), eq(weighIn.activityId, activityId)))
    .orderBy(asc(weighIn.day));
  return { start: rows.find((r) => r.isStart), later: rows.filter((r) => !r.isStart) };
}

/** Whether an organizer ever took this line's points from this PAX. Weights never pay them back. */
async function takenByOrganizer(tx: Tx | Db, paxId: string, activityId: string) {
  const [row] = await tx
    .select({ id: ledgerEntry.id })
    .from(ledgerEntry)
    .where(and(awardTakenBy(paxId), eq(ledgerEntry.activityId, activityId)))
    .limit(1);
  return !!row;
}

/**
 * Pays the line when any weight reaches the goal, and takes that back when no
 * weight does any more, which only a changed or deleted weight can cause:
 * gaining some back adds a weight and leaves the one that reached it. Only a
 * credit written here is ever taken back, never a tap or an organizer's credit.
 */
async function settle(tx: Tx, a: ActivityRow, paxId: string, now: Date): Promise<number> {
  const { start, later } = await weightsOf(tx, paxId, a.id);
  const reached = start && later.find((w) => poundsLost(start.pounds, w.pounds) >= a.weightLoss!);
  const live = await tx
    .select()
    .from(ledgerEntry)
    .where(and(eq(ledgerEntry.paxId, paxId), eq(ledgerEntry.activityId, a.id), eq(ledgerEntry.kind, "credit"), notVoided));

  if (reached) {
    if (live.length || (await takenByOrganizer(tx, paxId, a.id))) return 0;
    const paid = await creditIn(
      tx,
      {
        paxId,
        activityId: a.id,
        day: reached.day,
        source: "evaluator",
        actor: EVALUATOR,
        note: "Weight goal reached.",
        requestId: `weight:${newId()}`,
      },
      now,
    );
    if (!paid.ok) throw new Refused(paid.reason);
    return paid.entry.points;
  }

  const own = live.find((e) => e.source === "evaluator" && e.actor === EVALUATOR);
  if (!own) return 0;
  await tx.insert(ledgerEntry).values({
    id: newId(),
    seasonId: own.seasonId, // the trigger copies the rest from the credit
    paxId,
    kind: "void",
    source: "evaluator",
    activityDate: own.activityDate,
    points: 0,
    voidsId: own.id,
    note: "Below the goal after a correction.",
    actor: EVALUATOR,
    requestId: `unweight:${own.id}`,
  });
  return -own.points;
}

/** Runs one change to a PAX's weights, then settles the points, all or nothing. */
async function change(
  db: Db,
  input: { paxId: string; activityId: string },
  now: Date,
  write: (tx: Tx, a: ActivityRow, s: SeasonRow, today: string) => Promise<void>,
): Promise<WeightResult> {
  try {
    return await db.transaction(async (tx) => {
      await lockPax(tx, input.paxId);
      // Held against an organizer changing the goal at the same moment.
      const [found] = await tx
        .select({ a: activity, s: season })
        .from(activity)
        .innerJoin(season, eq(season.id, activity.seasonId))
        .where(eq(activity.id, input.activityId))
        .for("share", { of: activity });
      if (!found || found.a.status !== "published" || found.a.weightLoss === null) throw new Refused(NOT_HERE);
      const { a, s } = found;
      const today = localToday(s.timezone, now);
      const window = editableWindow(s, today);
      if (window.from > window.to) throw new Refused(LOGGING_CLOSED);
      await write(tx, a, s, today);
      const points = await settle(tx, a, input.paxId, now);
      const { start, later } = await weightsOf(tx, input.paxId, a.id);
      const newest = later.at(-1);
      return { ok: true, seasonId: s.id, goal: found.a.weightLoss, lost: start && newest ? poundsLost(start.pounds, newest.pounds) : 0, points };
    });
  } catch (e) {
    if (e instanceof Refused) return { ok: false, reason: e.message };
    // A failed query's error holds its values, here a weight, and the server
    // prints what is thrown. Only the database's code goes on.
    const { code, cause } = e as { code?: string; cause?: { code?: string } };
    throw new Error(`Saving a weight failed (${cause?.code ?? code ?? "no code"}).`);
  }
}

/** The one starting weight. Free to change in the line's first days, then set once and fixed. */
export function saveStart(db: Db, input: { paxId: string; activityId: string; pounds: string }, now = new Date()) {
  return change(db, input, now, async (tx, a, s, today) => {
    const pounds = poundsOf(input.pounds);
    if (pounds === null) throw new Refused(POUNDS_MESSAGE);
    const { opens, closes, startLastDay } = daysOf(a, s);
    const { start } = await weightsOf(tx, input.paxId, a.id);
    // The same weight again is a save repeated after a dropped connection.
    if (start?.pounds === pounds) return;
    if (start && today > startLastDay) throw new Refused(startFixed(startLastDay));
    if (today < opens || today > closes) throw new Refused("That date is outside this challenge.");
    if (start)
      await tx
        .update(weighIn)
        .set({ pounds })
        .where(and(eq(weighIn.paxId, input.paxId), eq(weighIn.activityId, a.id), eq(weighIn.isStart, true)));
    else await tx.insert(weighIn).values({ id: newId(), activityId: a.id, paxId: input.paxId, isStart: true, day: today, pounds });
  });
}

/** The weight for one day. Saving that day again replaces it. */
export function saveWeight(db: Db, input: { paxId: string; activityId: string; day: string; pounds: string }, now = new Date()) {
  return change(db, input, now, async (tx, a, s) => {
    const pounds = poundsOf(input.pounds);
    if (pounds === null) throw new Refused(POUNDS_MESSAGE);
    const bad = entryProblem({ ...a, noteRequired: false }, s, { day: input.day, source: "pax" }, now);
    if (bad) throw new Refused(bad);
    if (!(await ruleOn(tx, a.id, input.day))) throw new Refused("This one has no points yet.");
    const { start, later } = await weightsOf(tx, input.paxId, a.id);
    if (!start) throw new Refused("Enter your starting weight first.");
    if (input.day < start.day) throw new Refused(`Your starting weight is from ${longDay(start.day)}. Pick that day or a later one.`);
    if (later.some((w) => w.day === input.day))
      await tx
        .update(weighIn)
        .set({ pounds })
        .where(and(eq(weighIn.paxId, input.paxId), eq(weighIn.activityId, a.id), eq(weighIn.day, input.day), eq(weighIn.isStart, false)));
    else
      await tx.insert(weighIn).values({ id: newId(), activityId: a.id, paxId: input.paxId, isStart: false, day: input.day, pounds });
  });
}

/** Deletes one day's weight for good. The starting weight is changed, never deleted. Already gone is fine. */
export function deleteWeight(db: Db, input: { paxId: string; activityId: string; day: string }, now = new Date()) {
  return change(db, input, now, async (tx, a) => {
    await tx
      .delete(weighIn)
      .where(and(eq(weighIn.paxId, input.paxId), eq(weighIn.activityId, a.id), eq(weighIn.day, input.day), eq(weighIn.isStart, false)));
  });
}

/** This PAX's own weights, one entry for each line of the season that tracks them. */
export async function loadWeights(db: Db, paxId: string, seasonId: string, today: string): Promise<WeightLine[]> {
  const lines = await db
    .select({ a: activity, s: season })
    .from(activity)
    .innerJoin(season, eq(season.id, activity.seasonId))
    .where(and(eq(activity.seasonId, seasonId), eq(activity.status, "published"), isNotNull(activity.weightLoss)))
    .orderBy(desc(activity.sort));
  return Promise.all(
    lines.map(async ({ a, s }) => {
      const [{ start, later }, removed] = await Promise.all([weightsOf(db, paxId, a.id), takenByOrganizer(db, paxId, a.id)]);
      const { opens, closes, startLastDay } = daysOf(a, s);
      const newest = later.at(-1);
      return {
        activityId: a.id,
        goal: a.weightLoss!,
        start: start?.pounds ?? null,
        startDay: start?.day ?? null,
        startOpen: today >= opens && today <= closes && (!start || today <= startLastDay),
        startLastDay,
        weights: later.map(({ day, pounds }) => ({ day, pounds })).reverse(),
        lost: start && newest ? poundsLost(start.pounds, newest.pounds) : 0,
        removed,
      };
    }),
  );
}

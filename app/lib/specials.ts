import { and, desc, eq, ne, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { activity, activityRule, ledgerEntry, season } from "@/db/schema";
import type { CapPeriod } from "./claim-key";
import { isRealDate, localToday } from "./dates";
import { newId } from "./ids";
import { longDay } from "./log-lines";

// What an organizer can do to a challenge: make one, price it, change its words
// and dates, show it and hide it. None of these writes to the ledger, so no
// PAX's total can move. A price is a new `activity_rule` version, never an edit.

export const NAME_MAX = 80;
export const HINT_MAX = 300;
export const POINTS_MAX = 100;
export const CAP_COUNT_MAX = 20;
export const PERIODS: CapPeriod[] = ["day", "week", "month", "season"];

// The messages are shared with the form checks that run before the database.
export const POINTS_MESSAGE = `Enter a whole number from 0 to ${POINTS_MAX}.`;
export const CAP_COUNT_MESSAGE = `Enter how many times it counts, from 1 to ${CAP_COUNT_MAX}.`;
export const ALREADY_LOGGED = "PAX have already logged this one, so new points can start tomorrow at the earliest.";

export type SpecialResult<T = object> = ({ ok: true } & T) | { ok: false; reason: string };
const no = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

export type RuleInput = {
  points: number;
  capCount: number;
  capPeriod: CapPeriod;
  /** The first day these points count for. */
  effectiveFrom: string;
};

type SeasonRow = typeof season.$inferSelect;
type ActivityRow = typeof activity.$inferSelect;

const inSeason = (day: string, s: SeasonRow) => day >= s.startsOn && day <= s.endsOn;

function checkRule(r: RuleInput): string | null {
  if (!Number.isInteger(r.points) || r.points < 0 || r.points > POINTS_MAX) return POINTS_MESSAGE;
  if (!Number.isInteger(r.capCount) || r.capCount < 1 || r.capCount > CAP_COUNT_MAX) return CAP_COUNT_MESSAGE;
  if (!PERIODS.includes(r.capPeriod)) return "Pick how often it counts.";
  if (!isRealDate(r.effectiveFrom)) return "Pick a date.";
  return null;
}

function checkDetails(d: { name: string; hint: string; startsOn: string | null; endsOn: string | null }, s: SeasonRow): string | null {
  if (!d.name.trim()) return "Enter a name.";
  if (d.name.trim().length > NAME_MAX) return `Keep the name to ${NAME_MAX} characters or fewer.`;
  if (d.hint.trim().length > HINT_MAX) return `Keep the rule to ${HINT_MAX} characters or fewer.`;
  for (const day of [d.startsOn, d.endsOn]) {
    if (day === null) continue;
    if (!isRealDate(day)) return "Pick a date.";
    if (!inSeason(day, s)) return `Pick dates from ${longDay(s.startsOn)} to ${longDay(s.endsOn)}, the days of ${s.name}.`;
  }
  if (d.startsOn !== null && d.endsOn !== null && d.startsOn > d.endsOn) return "The last day comes before the first day.";
  return null;
}

/** "Post at an AO" becomes "post-at-an-ao". Never empty. */
function slugOf(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "special";
}

const NAME_TAKEN = "Another challenge already has that name.";

/** Thrown inside a transaction to roll it back with a message for the organizer. */
class Refused extends Error {}

/** Postgres error 23505 is a unique index refusing a repeat. */
const isRepeat = (e: unknown) =>
  (e as { cause?: { code?: string } })?.cause?.code === "23505" || (e as { code?: string })?.code === "23505";

/** Locks the activity row, so two organizers cannot add the same version at once. */
async function lockActivity(tx: Tx, activityId: string) {
  const [found] = await tx
    .select({ a: activity, s: season })
    .from(activity)
    .innerJoin(season, eq(season.id, activity.seasonId))
    .where(eq(activity.id, activityId))
    .for("update", { of: activity });
  return found;
}

async function nameTaken(tx: Tx, seasonId: string, name: string, exceptId?: string) {
  const [row] = await tx
    .select({ id: activity.id })
    .from(activity)
    .where(
      and(
        eq(activity.seasonId, seasonId),
        sql`lower(${activity.name}) = lower(${name})`,
        exceptId ? ne(activity.id, exceptId) : undefined,
      ),
    )
    .limit(1);
  return !!row;
}

/** Whether any ledger row, voided or not, was ever written for this activity. */
export async function hasLedgerRows(db: Db | Tx, activityId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: ledgerEntry.id })
    .from(ledgerEntry)
    .where(eq(ledgerEntry.activityId, activityId))
    .limit(1);
  return !!row;
}

/**
 * Adds a version of the activity's rule. With no ledger row it may start on any
 * day of the season. With one, it starts tomorrow or later, so a price that was
 * already paid out is never rewritten. The caller holds the activity lock.
 */
async function insertRule(
  tx: Tx,
  a: ActivityRow,
  s: SeasonRow,
  r: RuleInput,
  actor: string,
  now: Date,
): Promise<SpecialResult<{ ruleId: string; repeated: boolean }>> {
  const bad = checkRule(r);
  if (bad) return no(bad);
  if (!inSeason(r.effectiveFrom, s))
    return no(`Pick a date from ${longDay(s.startsOn)} to ${longDay(s.endsOn)}, the days of ${s.name}.`);

  if (r.effectiveFrom <= localToday(s.timezone, now) && (await hasLedgerRows(tx, a.id))) return no(ALREADY_LOGGED);

  const [latest] = await tx
    .select()
    .from(activityRule)
    .where(eq(activityRule.activityId, a.id))
    .orderBy(desc(activityRule.version))
    .limit(1);
  if (latest) {
    // A press repeated after a dropped connection saves one version, not two.
    if (
      latest.points === r.points &&
      latest.capCount === r.capCount &&
      latest.capPeriod === r.capPeriod &&
      latest.effectiveFrom === r.effectiveFrom
    )
      return { ok: true, ruleId: latest.id, repeated: true };
    // The rule in force is the one with the latest start date, so an earlier
    // start than a version that is already there would never be used.
    const newest = await tx
      .select({ from: sql<string>`max(${activityRule.effectiveFrom})` })
      .from(activityRule)
      .where(eq(activityRule.activityId, a.id));
    const newestFrom = newest[0]?.from;
    if (newestFrom && r.effectiveFrom < newestFrom)
      return no(`A newer price already starts on ${longDay(newestFrom)}. Pick that date or later.`);
  }

  const id = newId();
  await tx.insert(activityRule).values({
    id,
    activityId: a.id,
    version: (latest?.version ?? 0) + 1,
    points: r.points,
    capCount: r.capCount,
    capPeriod: r.capPeriod,
    // Where it counts and any season limit stay as the last version had them.
    perAo: latest?.perAo ?? false,
    seasonCap: latest?.seasonCap ?? null,
    target: latest?.target ?? null,
    effectiveFrom: r.effectiveFrom,
    createdBy: actor,
  });
  return { ok: true, ruleId: id, repeated: false };
}

export type NewActivity = {
  seasonId: string;
  name: string;
  hint: string;
  startsOn: string | null;
  endsOn: string | null;
  noteRequired: boolean;
  /**
   * Left out, the activity is an unpriced draft, like the February placeholder.
   * With no start date the points count from the first day of its window.
   */
  rule?: Omit<RuleInput, "effectiveFrom"> & { effectiveFrom?: string };
  actor: string;
};

/** A new special. It starts hidden, and stays hidden until `publish`. */
export async function createActivity(db: Db, input: NewActivity, now = new Date()): Promise<SpecialResult<{ id: string }>> {
  const name = input.name.trim();
  const hint = input.hint.trim();
  try {
    return await db.transaction(async (tx) => {
      const [s] = await tx.select().from(season).where(eq(season.id, input.seasonId));
      if (!s) return no("That season is not here.");
      const bad = checkDetails({ name, hint, startsOn: input.startsOn, endsOn: input.endsOn }, s);
      if (bad) return no(bad);
      if (await nameTaken(tx, s.id, name)) return no(NAME_TAKEN);

      const taken = new Set(
        (await tx.select({ slug: activity.slug }).from(activity).where(eq(activity.seasonId, s.id))).map((r) => r.slug),
      );
      const base = slugOf(name);
      let slug = base;
      for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;

      const [last] = await tx
        .select({ sort: sql<number>`coalesce(max(${activity.sort}), 0)::int` })
        .from(activity)
        .where(eq(activity.seasonId, s.id));
      const [a] = await tx
        .insert(activity)
        .values({
          id: `${s.id}-${slug}`,
          seasonId: s.id,
          slug,
          name,
          hint,
          section: "special",
          kind: "claim",
          status: "draft",
          noteRequired: input.noteRequired,
          startsOn: input.startsOn,
          endsOn: input.endsOn,
          sort: last.sort + 10,
          updatedBy: input.actor,
        })
        .returning();

      if (input.rule) {
        const from = input.rule.effectiveFrom ?? input.startsOn ?? s.startsOn;
        const priced = await insertRule(tx, a, s, { ...input.rule, effectiveFrom: from }, input.actor, now);
        // Throwing rolls the new activity back with it.
        if (!priced.ok) throw new Refused(priced.reason);
      }
      return { ok: true, id: a.id };
    });
  } catch (e) {
    if (e instanceof Refused) return no(e.message);
    if (isRepeat(e)) return no("That was saved a moment ago. Reload the page and look again.");
    throw e;
  }
}

export type RuleChange = RuleInput & { activityId: string; actor: string };

/** Prices an activity, or changes its price or cap from a date. */
export async function addRule(db: Db, input: RuleChange, now = new Date()): Promise<SpecialResult<{ ruleId: string; repeated: boolean }>> {
  const bad = checkRule(input);
  if (bad) return no(bad);
  return db.transaction(async (tx) => {
    const found = await lockActivity(tx, input.activityId);
    if (!found) return no("That challenge is not here.");
    return insertRule(tx, found.a, found.s, input, input.actor, now);
  });
}

export type Details = {
  activityId: string;
  name: string;
  hint: string;
  startsOn: string | null;
  endsOn: string | null;
  noteRequired: boolean;
  actor: string;
};

/** Words, dates and the note box. Never touches a rule, so no points move. */
export async function updateDetails(db: Db, input: Details): Promise<SpecialResult> {
  const name = input.name.trim();
  const hint = input.hint.trim();
  try {
    return await db.transaction(async (tx) => {
      const found = await lockActivity(tx, input.activityId);
      if (!found) return no("That challenge is not here.");
      const bad = checkDetails({ name, hint, startsOn: input.startsOn, endsOn: input.endsOn }, found.s);
      if (bad) return no(bad);
      if (await nameTaken(tx, found.s.id, name, found.a.id)) return no(NAME_TAKEN);
      await tx
        .update(activity)
        .set({
          name,
          hint,
          startsOn: input.startsOn,
          endsOn: input.endsOn,
          noteRequired: input.noteRequired,
          updatedBy: input.actor,
          updatedAt: new Date(),
        })
        .where(eq(activity.id, found.a.id));
      return { ok: true };
    });
  } catch (e) {
    if (isRepeat(e)) return no(NAME_TAKEN);
    throw e;
  }
}

/** Shows the activity on the log page. It needs a name, a price and dates inside the season. */
export async function publish(db: Db, input: { activityId: string; actor: string }): Promise<SpecialResult> {
  return db.transaction(async (tx) => {
    const found = await lockActivity(tx, input.activityId);
    if (!found) return no("That challenge is not here.");
    const { a, s } = found;
    if (a.status === "published") return { ok: true };
    const bad = checkDetails({ name: a.name, hint: "", startsOn: a.startsOn, endsOn: a.endsOn }, s);
    if (bad) return no(bad);
    const [priced] = await tx
      .select({ id: activityRule.id })
      .from(activityRule)
      .where(eq(activityRule.activityId, a.id))
      .limit(1);
    if (!priced) return no("Set points before publishing.");
    await tx
      .update(activity)
      .set({ status: "published", updatedBy: input.actor, updatedAt: new Date() })
      .where(eq(activity.id, a.id));
    return { ok: true };
  });
}

/** Hides the activity from the log page. Every point already earned stays. */
export async function retire(db: Db, input: { activityId: string; actor: string }): Promise<SpecialResult> {
  return db.transaction(async (tx) => {
    const found = await lockActivity(tx, input.activityId);
    if (!found) return no("That challenge is not here.");
    if (found.a.status === "retired") return { ok: true };
    await tx
      .update(activity)
      .set({ status: "retired", updatedBy: input.actor, updatedAt: new Date() })
      .where(eq(activity.id, found.a.id));
    return { ok: true };
  });
}

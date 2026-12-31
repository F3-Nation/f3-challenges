import { and, desc, eq, ne, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { activity, activityRule, ledgerEntry, season, weighIn } from "@/db/schema";
import { addDays, daysBetween, isRealDate, localToday } from "./dates";
import { newId } from "./ids";
import { notVoided } from "./ledger";
import { amountText, amountWithUnit, longDay, rulesOn } from "./log-lines";
import {
  ALREADY_LOGGED,
  checkRule,
  DAILY_LIMIT_PAID,
  HINT_MAX,
  NAME_MAX,
  NO_TARGET_ON_TAP,
  ruleProblem,
  TARGET_MESSAGE,
  targetDropProblem,
  TYPE_CHANGED,
  TYPE_LOCKED,
  UNIT_MESSAGE,
  unitProblem,
  WEIGHT_NEEDS_NEW,
  WEIGHT_NEEDS_ONCE,
  WEIGHTS_IN,
  type RuleInput,
} from "./special-checks";

// What an organizer can do to a challenge: make one, price it, change its words
// and dates, show it and hide it. None of these writes to the ledger, so no
// PAX's total can move. A price is a new `activity_rule` version, never an edit.
// Each runs in its own transaction, or in a savepoint of the caller's: it
// returns a refusal and does not throw, so a caller that saves several parts
// must throw to undo the rest.

export type SpecialResult<T = object> = ({ ok: true } & T) | { ok: false; reason: string };
const no = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

type SeasonRow = typeof season.$inferSelect;
type ActivityRow = typeof activity.$inferSelect;

const inSeason = (day: string, s: SeasonRow) => day >= s.startsOn && day <= s.endsOn;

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

/**
 * The unique index that refused a write, from Postgres error 23505, or null.
 * Drizzle wraps the driver's error in `cause`.
 */
function refusedBy(e: unknown): string | null {
  for (const err of [e, (e as { cause?: unknown })?.cause] as { code?: string; constraint?: string }[])
    if (err?.code === "23505") return err.constraint ?? "";
  return null;
}
const NAME_INDEX = "activity_name_unq";

/**
 * The database's own refusals, in words an organizer can act on, or null. The
 * app checks these first; this covers a save that races another one.
 */
function plainRefusal(e: unknown): string | null {
  for (const err of [e, (e as { cause?: unknown })?.cause] as { code?: string; constraint?: string; message?: string }[]) {
    if (err?.code === "23514" && err.constraint === "activity_unit_ck") return UNIT_MESSAGE;
    if (err?.code === "23514" && err.constraint === "rule_target_ck") return TARGET_MESSAGE;
    if (err?.code !== "P0001") continue;
    if (/type cannot change/.test(err.message ?? "")) return TYPE_LOCKED;
    if (/needs a target/.test(err.message ?? "")) return TARGET_MESSAGE;
    if (/only a counter/.test(err.message ?? "")) return NO_TARGET_ON_TAP;
    if (/set points before/.test(err.message ?? "")) return "Set points before publishing.";
  }
  return null;
}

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

async function nameTaken(tx: Db | Tx, seasonId: string, name: string, exceptId?: string) {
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
  const bad = ruleProblem(r, s);
  if (bad) return no(bad);
  if (a.kind !== "counter" && (r.target ?? null) !== null) return no(NO_TARGET_ON_TAP);
  const logged = await hasLedgerRows(tx, a.id);
  const today = localToday(s.timezone, now);
  if (r.effectiveFrom <= today && logged) return no(ALREADY_LOGGED);

  const versions = await tx
    .select()
    .from(activityRule)
    .where(eq(activityRule.activityId, a.id))
    .orderBy(desc(activityRule.version));
  const latest = versions.at(0);
  // A counter pays once, when the sum reaches the target. Its target stays as
  // the last version had it unless a new one is given.
  const counter = a.kind === "counter";
  const target = counter ? (r.target ?? latest?.target ?? null) : null;
  if (counter) {
    if (target === null) return no(TARGET_MESSAGE);
    const earliest = logged ? addDays(today, 1) : s.startsOn;
    const drop = targetDropProblem(versions, { effectiveFrom: r.effectiveFrom, target }, s, earliest, a.unit);
    if (drop) return no(drop);
  }
  const capCount = counter ? 1 : r.capCount;
  const capPeriod = counter ? "season" : r.capPeriod;
  if (a.weightLoss !== null && (capCount !== 1 || capPeriod !== "season")) return no(WEIGHT_NEEDS_ONCE);
  if (latest) {
    // A press repeated after a dropped connection saves one version, not two.
    if (
      latest.points === r.points &&
      latest.capCount === capCount &&
      latest.capPeriod === capPeriod &&
      latest.target === target &&
      latest.effectiveFrom === r.effectiveFrom
    )
      return { ok: true, ruleId: latest.id, repeated: true };
  }
  // A start before a version that is already scheduled is fine: each day uses
  // the version with the latest start on or before it, so this one holds until
  // the later one starts.

  const id = newId();
  await tx.insert(activityRule).values({
    id,
    activityId: a.id,
    version: (latest?.version ?? 0) + 1,
    points: r.points,
    capCount,
    capPeriod,
    // Where it counts and any season limit stay as the last version had them.
    perAo: latest?.perAo ?? false,
    seasonCap: latest?.seasonCap ?? null,
    target,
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
  /** "counter" adds up amounts in `unit` to the rule's target. Left out, a one-tap claim. */
  kind?: "claim" | "counter";
  unit?: string | null;
  /**
   * Left out, the activity is an unpriced draft, like the February placeholder.
   * With no start date the points count from the first day of its window.
   */
  rule?: Omit<RuleInput, "effectiveFrom"> & { effectiveFrom?: string };
  actor: string;
  /** The organizer's press. The same press again returns the special it made. */
  requestId?: string;
};

/** The special a press already made, if it made one. */
async function madeBy(db: Db | Tx, requestId: string | undefined) {
  if (!requestId) return null;
  const [row] = await db.select({ id: activity.id }).from(activity).where(eq(activity.requestId, requestId));
  return row ?? null;
}

/**
 * A new special. It starts hidden, and stays hidden until `publish`. `repeated`
 * means an earlier press made it, and nothing in this one was saved.
 */
export async function createActivity(
  db: Db | Tx,
  input: NewActivity,
  now = new Date(),
): Promise<SpecialResult<{ id: string; repeated: boolean }>> {
  const name = input.name.trim();
  const hint = input.hint.trim();
  const kind = input.kind ?? "claim";
  const unit = kind === "counter" ? (input.unit ?? "").trim() : null;
  try {
    return await db.transaction(async (tx) => {
      // Before the name check: the first press already took this name.
      const earlier = await madeBy(tx, input.requestId);
      if (earlier) return { ok: true, id: earlier.id, repeated: true };
      const [s] = await tx.select().from(season).where(eq(season.id, input.seasonId));
      if (!s) return no("That season is not here.");
      const bad =
        checkDetails({ name, hint, startsOn: input.startsOn, endsOn: input.endsOn }, s) ??
        (unit === null ? null : unitProblem(unit));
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
          kind,
          unit,
          status: "draft",
          noteRequired: input.noteRequired,
          startsOn: input.startsOn,
          endsOn: input.endsOn,
          sort: last.sort + 10,
          requestId: input.requestId ?? null,
          updatedBy: input.actor,
        })
        .returning();

      if (input.rule) {
        const from = input.rule.effectiveFrom ?? input.startsOn ?? s.startsOn;
        const priced = await insertRule(tx, a, s, { ...input.rule, effectiveFrom: from }, input.actor, now);
        // Throwing rolls the new activity back with it.
        if (!priced.ok) throw new Refused(priced.reason);
      }
      return { ok: true, id: a.id, repeated: false };
    });
  } catch (e) {
    if (e instanceof Refused) return no(e.message);
    const plain = plainRefusal(e);
    if (plain) return no(plain);
    const index = refusedBy(e);
    if (index === null) throw e;
    // The same press arrived twice at once, and the other one saved it.
    const earlier = await madeBy(db, input.requestId);
    if (earlier) return { ok: true, id: earlier.id, repeated: true };
    // A name that differs only in case also gives the same id, so that index
    // may be the one that refused it.
    if (index === NAME_INDEX || (await nameTaken(db, input.seasonId, name))) return no(NAME_TAKEN);
    return no("That was saved a moment ago. Reload the page and look again.");
  }
}

export type RuleChange = RuleInput & {
  activityId: string;
  actor: string;
  /** The type the editor showed. A different saved type means the page is stale. */
  kind?: "claim" | "counter";
};

/** Prices an activity, or changes its price or cap from a date. */
export async function addRule(db: Db | Tx, input: RuleChange, now = new Date()): Promise<SpecialResult<{ ruleId: string; repeated: boolean }>> {
  const bad = checkRule(input);
  if (bad) return no(bad);
  try {
    return await db.transaction(async (tx) => {
      const found = await lockActivity(tx, input.activityId);
      if (!found) return no("That challenge is not here.");
      if (input.kind !== undefined && input.kind !== found.a.kind) return no(TYPE_CHANGED);
      return insertRule(tx, found.a, found.s, input, input.actor, now);
    });
  } catch (e) {
    const plain = plainRefusal(e);
    if (plain) return no(plain);
    throw e;
  }
}

/**
 * Whether a special still holds exactly what this press sent. A press that
 * arrives twice does; one that was changed after a lost answer does not.
 */
export async function savedAs(db: Db | Tx, id: string, input: NewActivity, live: boolean): Promise<boolean> {
  const [a] = await db.select().from(activity).where(eq(activity.id, id));
  const rules = await db.select().from(activityRule).where(eq(activityRule.activityId, id));
  const { rule } = input;
  const samePrice = rule
    ? rules.length === 1 &&
      rules[0].points === rule.points &&
      rules[0].capCount === rule.capCount &&
      rules[0].capPeriod === rule.capPeriod &&
      rules[0].target === (rule.target ?? null) &&
      (rule.effectiveFrom === undefined || rules[0].effectiveFrom === rule.effectiveFrom)
    : rules.length === 0;
  return (
    samePrice &&
    a.name === input.name.trim() &&
    a.hint === input.hint.trim() &&
    a.kind === (input.kind ?? "claim") &&
    a.unit === (input.unit ?? null) &&
    a.startsOn === input.startsOn &&
    a.endsOn === input.endsOn &&
    a.noteRequired === input.noteRequired &&
    a.status === (live ? "published" : "draft")
  );
}

/**
 * Pays from the day the special opens, when that is before its first price: the
 * price of the first priced day starts then instead. Only for one no PAX has
 * logged, as any new price that starts in the past is.
 */
export async function payFromOpening(
  db: Db | Tx,
  input: { activityId: string; actor: string },
  now = new Date(),
): Promise<SpecialResult> {
  return db.transaction(async (tx) => {
    const found = await lockActivity(tx, input.activityId);
    if (!found) return no("That challenge is not here.");
    const { a, s } = found;
    const rules = await tx.select().from(activityRule).where(eq(activityRule.activityId, a.id));
    const first = rules.map((r) => r.effectiveFrom).sort().at(0);
    const opens = a.startsOn ?? s.startsOn;
    if (first === undefined || opens >= first) return { ok: true };
    const { points, capCount, capPeriod, target } = rulesOn(rules, first).get(a.id)!;
    return insertRule(tx, a, s, { points, capCount, capPeriod, target, effectiveFrom: opens }, input.actor, now);
  });
}

/**
 * One tap, or adds up to a target in `unit`. The type can change only while
 * the challenge has no points: after that the database refuses, and so does this.
 */
export async function setKind(
  db: Db | Tx,
  input: { activityId: string; kind: "claim" | "counter"; unit: string | null; actor: string },
): Promise<SpecialResult> {
  const unit = input.kind === "counter" ? (input.unit ?? "").trim() : null;
  if (unit !== null) {
    const bad = unitProblem(unit);
    if (bad) return no(bad);
  }
  try {
    return await db.transaction(async (tx) => {
      const found = await lockActivity(tx, input.activityId);
      if (!found) return no("That challenge is not here.");
      if (found.a.kind === "award") return no(TYPE_LOCKED);
      if (input.kind !== "claim" && found.a.weightLoss !== null) return no(WEIGHT_NEEDS_ONCE);
      await tx
        .update(activity)
        .set({ kind: input.kind, unit, ...(input.kind === "claim" && { dailyLimit: null }), updatedBy: input.actor, updatedAt: new Date() })
        .where(eq(activity.id, found.a.id));
      return { ok: true };
    });
  } catch (e) {
    const plain = plainRefusal(e);
    if (plain) return no(plain);
    throw e;
  }
}

/**
 * Lets PAX track their weight on a one-tap line, and pays it at `pounds` lost.
 * Null turns that off. A tap and the weights use up the same claim, so the line
 * must pay once a season at every price it ever had. Fixed once any PAX has a
 * weight there, so a new number never changes who has reached it.
 */
export async function setWeightLoss(
  db: Db | Tx,
  input: { activityId: string; pounds: number | null; actor: string },
): Promise<SpecialResult> {
  return db.transaction(async (tx) => {
    const found = await lockActivity(tx, input.activityId);
    if (!found) return no("That challenge is not here.");
    const { a } = found;
    if (a.weightLoss === input.pounds) return { ok: true };
    const [used] = await tx.select({ id: weighIn.id }).from(weighIn).where(eq(weighIn.activityId, a.id)).limit(1);
    if (used) return no(WEIGHTS_IN);
    if (input.pounds !== null) {
      const rules = await tx.select().from(activityRule).where(eq(activityRule.activityId, a.id));
      const once = rules.every((r) => r.capCount === 1 && r.capPeriod === "season" && !r.perAo);
      if (!once) return no(WEIGHT_NEEDS_NEW);
      if (a.kind !== "claim" || a.aoKind !== null) return no(WEIGHT_NEEDS_ONCE);
    }
    await tx
      .update(activity)
      .set({ weightLoss: input.pounds, updatedBy: input.actor, updatedAt: new Date() })
      .where(eq(activity.id, a.id));
    return { ok: true };
  });
}

/**
 * The most of one day that counts toward a counter's target, or null for all of
 * it. Amounts already logged keep their day, so a new limit applies to those
 * days too. It cannot change once a PAX has been paid, because that could leave
 * them paid below the target.
 */
export async function setDailyLimit(
  db: Db | Tx,
  input: { activityId: string; limit: number | null; actor: string },
): Promise<SpecialResult> {
  return db.transaction(async (tx) => {
    const found = await lockActivity(tx, input.activityId);
    if (!found) return no("That challenge is not here.");
    const { a, s } = found;
    if (a.dailyLimit === input.limit) return { ok: true };
    if (a.kind !== "counter") return no("Only a challenge that adds up to a target has a daily limit.");
    const [paid] = await tx
      .select({ id: ledgerEntry.id })
      .from(ledgerEntry)
      .where(and(eq(ledgerEntry.activityId, a.id), eq(ledgerEntry.kind, "credit"), notVoided))
      .limit(1);
    if (paid) return no(DAILY_LIMIT_PAID);
    if (input.limit !== null) {
      const days = daysBetween(a.startsOn ?? s.startsOn, a.endsOn ?? s.endsOn) + 1;
      const most = input.limit * days;
      const rules = await tx.select({ target: activityRule.target }).from(activityRule).where(eq(activityRule.activityId, a.id));
      if (rules.some((r) => r.target !== null && r.target > most))
        return no(`At ${amountWithUnit(input.limit, a.unit)} a day, ${days} days reach ${amountText(most)} at most, below the target.`);
    }
    await tx
      .update(activity)
      .set({ dailyLimit: input.limit, updatedBy: input.actor, updatedAt: new Date() })
      .where(eq(activity.id, a.id));
    return { ok: true };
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
export async function updateDetails(db: Db | Tx, input: Details): Promise<SpecialResult> {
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
    // Another rename to the same name, in any letter case, saved first.
    if (refusedBy(e) === NAME_INDEX) return no(NAME_TAKEN);
    throw e;
  }
}

/** Shows the activity on the log page. It needs a name, a price and dates inside the season. */
export async function publish(db: Db | Tx, input: { activityId: string; actor: string }): Promise<SpecialResult> {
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
export async function retire(db: Db | Tx, input: { activityId: string; actor: string }): Promise<SpecialResult> {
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

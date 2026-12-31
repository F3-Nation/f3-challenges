import { asc, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { activity, activityRule, season } from "@/db/schema";
import type { CapPeriod } from "./claim-key";
import { localToday } from "./dates";
import { rulesOn } from "./log-lines";
import { hasLedgerRows } from "./specials";

export type RuleVersion = {
  version: number;
  points: number;
  capCount: number;
  capPeriod: CapPeriod;
  perAo: boolean;
  seasonCap: number | null;
  /** What a counter adds up to. Null for the rest. */
  target: number | null;
  effectiveFrom: string;
};

export type SpecialRow = {
  id: string;
  name: string;
  hint: string;
  section: "core" | "special";
  kind: "claim" | "counter" | "award";
  status: "draft" | "published" | "retired";
  /** Whether the log page asks for an AO, and which kind. */
  aoKind: "any_post" | "outpost" | null;
  noteRequired: boolean;
  /** What a counter is counted in, such as "miles". Null for the rest. */
  unit: string | null;
  /** The pounds to lose where PAX can track their weight, else null. */
  weightLoss: number | null;
  /** The most of one day that counts toward a counter's target, else null. */
  dailyLimit: number | null;
  startsOn: string | null;
  endsOn: string | null;
  /** Every version, oldest first. Empty means unpriced. */
  rules: RuleVersion[];
  /** The version in force on the day asked for, if any has started. */
  inForce: RuleVersion | null;
};

const toVersion = (r: typeof activityRule.$inferSelect): RuleVersion => ({
  version: r.version,
  points: r.points,
  capCount: r.capCount,
  capPeriod: r.capPeriod,
  perAo: r.perAo,
  seasonCap: r.seasonCap,
  target: r.target,
  effectiveFrom: r.effectiveFrom,
});

/**
 * The price a list shows: the one in force, or before any has started, the one
 * that pays on the first priced day. A version added later for that same day
 * replaces an older one, as it does for PAX.
 */
export function shownPrice(row: Pick<SpecialRow, "id" | "rules" | "inForce">): RuleVersion | null {
  if (row.inForce) return row.inForce;
  const first = row.rules.map((r) => r.effectiveFrom).sort()[0];
  if (!first) return null;
  return rulesOn(row.rules.map((r) => ({ ...r, activityId: row.id })), first).get(row.id) ?? null;
}

/** Every activity of a season with its rule versions, in the order the log page uses. */
export async function loadSpecials(db: Db, seasonId: string, today: string): Promise<SpecialRow[]> {
  const [activities, rules] = await Promise.all([
    db
      .select()
      .from(activity)
      .where(eq(activity.seasonId, seasonId))
      .orderBy(asc(activity.sort), asc(activity.name)),
    db
      .select({ r: activityRule })
      .from(activityRule)
      .innerJoin(activity, eq(activity.id, activityRule.activityId))
      .where(eq(activity.seasonId, seasonId))
      .orderBy(asc(activityRule.version)),
  ]);
  const current = rulesOn(rules.map((x) => x.r), today);
  return activities.map((a) => {
    const now = current.get(a.id);
    return {
      id: a.id,
      name: a.name,
      hint: a.hint,
      section: a.section,
      kind: a.kind,
      status: a.status,
      aoKind: a.aoKind,
      noteRequired: a.noteRequired,
      unit: a.unit,
      weightLoss: a.weightLoss,
      dailyLimit: a.dailyLimit,
      startsOn: a.startsOn,
      endsOn: a.endsOn,
      rules: rules.filter((x) => x.r.activityId === a.id).map((x) => toVersion(x.r)),
      inForce: now ? toVersion(now) : null,
    };
  });
}

/** One activity for its edit page, with its season and whether any row was ever logged. */
export async function loadSpecial(db: Db, activityId: string, now = new Date()) {
  const [found] = await db
    .select({ a: activity, s: season })
    .from(activity)
    .innerJoin(season, eq(season.id, activity.seasonId))
    .where(eq(activity.id, activityId));
  if (!found) return null;
  const [rows, logged] = await Promise.all([
    loadSpecials(db, found.s.id, localToday(found.s.timezone, now)),
    hasLedgerRows(db, activityId),
  ]);
  const special = rows.find((r) => r.id === activityId);
  return special ? { special, season: found.s, logged } : null;
}

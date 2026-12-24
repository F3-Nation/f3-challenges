import { eq } from "drizzle-orm";
import { lastLoggableDay } from "../app/lib/dates";
import type { Db } from "./client";
import { activity, activityRule, season } from "./schema";
import {
  RULES_EFFECTIVE_FROM,
  SCORECARD_2027,
  SEASON_2027,
} from "./scorecard-2027";

/** Which season to load into, and how its dates treat the scorecard. */
export type LoadPlan = {
  id: string;
  name: string;
  startsOn: string;
  endsOn: string;
  /** Days after endsOn that a PAX can still log. */
  graceDays: number;
  isPublic: boolean;
  /** true: keep each line's own date window. false: the season's dates rule. */
  ownDates: boolean;
  /** First day of every version 1 rule. */
  effectiveFrom: string;
};

export const PLAN_2027: LoadPlan = {
  id: SEASON_2027.id,
  name: SEASON_2027.name,
  startsOn: SEASON_2027.startsOn,
  endsOn: SEASON_2027.endsOn,
  graceDays: SEASON_2027.graceDays,
  isPublic: SEASON_2027.isPublic,
  ownDates: true,
  effectiveFrom: RULES_EFFECTIVE_FROM,
};

/** Hidden from the front page, one loggable day, rules from its first day. */
export const pilotPlan = (from: string, to: string): LoadPlan => ({
  id: "pilot",
  name: "Iron Clad pilot",
  startsOn: from,
  endsOn: to,
  graceDays: 0,
  isPublic: false,
  ownDates: false,
  effectiveFrom: from,
});

const ACTOR = "system:seed";

export type LoadReport = {
  seasonId: string;
  seasonAdded: boolean;
  added: string[];
  published: string[];
  skipped: string[];
};

/**
 * Loads the scorecard into one season. Every line goes in as a draft, gets its
 * version 1 rule, and is then published, because the database refuses to
 * publish an activity with no rule. A line that already exists is skipped and
 * never changed, so running this twice does nothing the second time.
 *
 * The pilot season takes the same lines with its own dates: each activity's own
 * date window is ignored and rules start on the pilot's first day. A line the
 * scorecard marks as a draft is never published.
 */
export async function loadScorecard(
  db: Db,
  plan: LoadPlan = PLAN_2027,
): Promise<LoadReport> {
  const { ownDates, effectiveFrom, ...row } = plan;
  const target = {
    ...row,
    timezone: SEASON_2027.timezone,
    tiers: SEASON_2027.tiers,
  };

  return db.transaction(async (tx) => {
    const report: LoadReport = {
      seasonId: target.id,
      seasonAdded: false,
      added: [],
      published: [],
      skipped: [],
    };

    const [existing] = await tx
      .select({ id: season.id })
      .from(season)
      .where(eq(season.id, target.id));
    if (!existing) {
      // A PAX can log until `endsOn + graceDays`. Two seasons must not share
      // any loggable day, or "the current season" is ambiguous.
      const lastLoggable = lastLoggableDay(target);
      for (const other of await tx.select().from(season)) {
        const otherLast = lastLoggableDay(other);
        if (target.startsOn <= otherLast && other.startsOn <= lastLoggable)
          throw new Error(
            `Season ${target.id} would overlap season ${other.id}. Nothing was written.`,
          );
      }
      await tx.insert(season).values(target);
      report.seasonAdded = true;
    }

    for (const [index, l] of SCORECARD_2027.entries()) {
      const id = `${target.id}-${l.slug}`;
      const [added] = await tx
        .insert(activity)
        .values({
          id,
          seasonId: target.id,
          slug: l.slug,
          name: l.name,
          hint: l.hint,
          section: l.section,
          kind: l.kind,
          status: "draft",
          aoKind: l.aoKind,
          isPost: l.isPost,
          noteRequired: l.noteRequired,
          unit: l.unit,
          startsOn: ownDates ? l.startsOn : null,
          endsOn: ownDates ? l.endsOn : null,
          sort: (index + 1) * 10,
          updatedBy: ACTOR,
        })
        .onConflictDoNothing()
        .returning({ id: activity.id });
      if (!added) {
        report.skipped.push(l.slug);
        continue;
      }
      report.added.push(l.slug);
      if (l.rule)
        await tx.insert(activityRule).values({
          id: `${id}-v1`,
          activityId: id,
          version: 1,
          ...l.rule,
          effectiveFrom,
          createdBy: ACTOR,
        });
      if (l.status === "published") {
        await tx
          .update(activity)
          .set({ status: "published" })
          .where(eq(activity.id, id));
        report.published.push(l.slug);
      }
    }
    return report;
  });
}

import { isDeepStrictEqual } from "node:util";
import { desc, eq } from "drizzle-orm";
import { lastLoggableDay } from "../app/lib/dates";
import type { SeasonFile } from "../app/lib/region-schema";
import type { Db } from "./client";
import { activity, activityRule, season } from "./schema";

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

const ACTOR = "system:seed";
/** Stands in for a line's slug when the season row itself differs. */
export const SEASON_ROW = "(season)";

export type Difference = { slug: string; field: string; file: unknown; database: unknown };

export type LoadReport = {
  seasonId: string;
  seasonAdded: boolean;
  added: string[];
  published: string[];
  skipped: string[];
  /** Where a row that was already there is not what the file says. Never written. */
  differs: Difference[];
};

/** Each of `want`'s fields that `have` holds another value for. Key order inside JSON does not count. */
const differences = (slug: string, want: object, have: object, prefix = ""): Difference[] =>
  Object.entries(want).flatMap(([field, file]: [string, unknown]) => {
    const database = (have as Record<string, unknown>)[field];
    return isDeepStrictEqual(file, database) ? [] : [{ slug, field: prefix + field, file, database }];
  });

/**
 * Loads a season file's scorecard into one season. Every line goes in as a
 * draft, gets its version 1 rule, and is then published, because the database
 * refuses to publish an activity with no rule. A season or line that already
 * exists is never changed: where it is not what the file says, the report
 * lists it. So running this twice does nothing the second time.
 *
 * The pilot season takes the same lines with its own dates: each activity's own
 * date window is ignored and rules start on the pilot's first day. A line the
 * scorecard marks as a draft is never published.
 */
export async function loadScorecard(db: Db, plan: LoadPlan, file: SeasonFile): Promise<LoadReport> {
  const { ownDates, effectiveFrom, ...row } = plan;
  const target = {
    ...row,
    timezone: file.season.timezone,
    tiers: file.season.tiers,
  };

  return db.transaction(async (tx) => {
    const report: LoadReport = {
      seasonId: target.id,
      seasonAdded: false,
      added: [],
      published: [],
      skipped: [],
      differs: [],
    };

    const [existing] = await tx.select().from(season).where(eq(season.id, target.id));
    if (existing) report.differs.push(...differences(SEASON_ROW, target, existing));
    else {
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

    for (const [index, l] of file.lines.entries()) {
      const id = `${target.id}-${l.slug}`;
      const want = {
        name: l.name,
        hint: l.hint,
        section: l.section,
        kind: l.kind,
        aoKind: l.aoKind,
        isPost: l.isPost,
        noteRequired: l.noteRequired,
        unit: l.unit,
        startsOn: ownDates ? l.startsOn : null,
        endsOn: ownDates ? l.endsOn : null,
        award: l.award ?? null,
        sort: (index + 1) * 10,
      };
      const [added] = await tx
        .insert(activity)
        .values({ id, seasonId: target.id, slug: l.slug, ...want, status: "draft", updatedBy: ACTOR })
        .onConflictDoNothing()
        .returning({ id: activity.id });
      if (!added) {
        report.skipped.push(l.slug);
        const [have] = await tx.select().from(activity).where(eq(activity.id, id));
        // Another line of the season holds this one's name or slug.
        if (!have) {
          report.differs.push({ slug: l.slug, field: "name", file: l.name, database: "(another line has this name or slug)" });
          continue;
        }
        report.differs.push(...differences(l.slug, { ...want, status: l.status }, have));
        // The newest price, by the order the app reads them in.
        const [rule] = await tx
          .select()
          .from(activityRule)
          .where(eq(activityRule.activityId, id))
          .orderBy(desc(activityRule.effectiveFrom), desc(activityRule.version))
          .limit(1);
        if (l.rule && rule) report.differs.push(...differences(l.slug, { ...l.rule, effectiveFrom }, rule, "rule."));
        else if (l.rule || rule)
          report.differs.push({ slug: l.slug, field: "rule", file: l.rule, database: rule ? `${rule.points} points` : null });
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

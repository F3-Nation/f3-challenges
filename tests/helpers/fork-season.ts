import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { activity, activityRule, ao, pax, season } from "@/db/schema";

// An invented season that shares nothing with the 2027 scorecard, so a feature
// that quietly depends on 2027 fails against it: the post line has another slug,
// the zone is Denver, the dates are not 1.1 to 3.31 and the tiers have other names.
export const FORK = {
  id: "fork-1",
  startsOn: "2039-02-03",
  endsOn: "2039-05-04",
  graceDays: 6,
  /** endsOn plus graceDays. */
  lastLoggable: "2039-05-10",
  timezone: "America/Denver",
  postId: "fork-1-beatdown",
  postSlug: "beatdown",
  aoId: "fork-ao-1",
  tiers: [
    { name: "Iron", points: 40 },
    { name: "Steel", points: 80 },
  ],
} as const;

/** Loads the fork season once, with one post line priced 1 point from its first day. Safe to call again. */
export async function loadForkSeason(db: Db) {
  const [there] = await db.select({ id: season.id }).from(season).where(eq(season.id, FORK.id));
  if (there) return FORK;
  await db.insert(season).values({
    id: FORK.id,
    name: "Fork test season",
    startsOn: FORK.startsOn,
    endsOn: FORK.endsOn,
    graceDays: FORK.graceDays,
    timezone: FORK.timezone,
    tiers: [...FORK.tiers],
  });
  await db.insert(ao).values({ id: FORK.aoId, name: "Fake AO Fork" }).onConflictDoNothing();
  await db.insert(activity).values({
    id: FORK.postId,
    seasonId: FORK.id,
    slug: FORK.postSlug,
    name: "Beatdown at an AO",
    section: "core",
    kind: "claim",
    aoKind: "any_post",
    isPost: true,
    updatedBy: "test",
  });
  await db.insert(activityRule).values({
    id: `${FORK.postId}-v1`,
    activityId: FORK.postId,
    version: 1,
    points: 1,
    capPeriod: "day",
    perAo: true,
    effectiveFrom: FORK.startsOn,
    createdBy: "test",
  });
  await db.update(activity).set({ status: "published" }).where(eq(activity.id, FORK.postId));
  return FORK;
}

/** A PAX with an invented name, for the fork season's tests. */
export async function forkPax(db: Db, id: string) {
  await db.insert(pax).values({ id, name: `Fake ${id}` });
  return id;
}

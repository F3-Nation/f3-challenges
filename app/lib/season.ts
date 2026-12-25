import { asc, desc, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { activity, season } from "@/db/schema";
import { lastLoggableDay, localToday } from "./dates";

/** The earliest-starting season whose last loggable day has not passed. */
export async function currentSeason(db: Db, now = new Date()) {
  const seasons = await db.select().from(season).orderBy(asc(season.startsOn));
  return seasons.find((s) => lastLoggableDay(s) >= localToday(s.timezone, now));
}

/**
 * The newest public season that has started, each judged in its own time
 * zone. Seasons never overlap. Pages that must keep showing a finished season
 * (the "has ended" message, the recap, finished history, the final board) read
 * this, so a successor season loaded early never hides the one that just ended.
 * The pilot (isPublic false) never shows as a finished season.
 */
export async function latestStartedSeason(db: Db, now = new Date()) {
  const seasons = await db.select().from(season).orderBy(desc(season.startsOn));
  return seasons.find((s) => s.isPublic && s.startsOn <= localToday(s.timezone, now));
}

/**
 * The season a PAX screen is about: the current season once it has started;
 * before that, the newest finished one if there is one; else the upcoming one,
 * so the opening screen still says "Opens <date>".
 */
export async function seasonForPax(db: Db, now = new Date()) {
  const current = await currentSeason(db, now);
  if (current && current.startsOn <= localToday(current.timezone, now)) return current;
  return (await latestStartedSeason(db, now)) ?? current;
}

/** The slugs of a season's lines, hidden ones too. */
export async function lineSlugs(db: Db, seasonId: string): Promise<string[]> {
  const rows = await db.select({ slug: activity.slug }).from(activity).where(eq(activity.seasonId, seasonId));
  return rows.map((r) => r.slug);
}

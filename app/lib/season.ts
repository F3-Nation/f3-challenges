import { asc } from "drizzle-orm";
import type { Db } from "@/db/client";
import { season } from "@/db/schema";
import { addDays, localToday } from "./dates";

/**
 * The earliest-starting season whose last loggable day has not passed. That day
 * is `endsOn + backfillDays - 1`, so a PAX can still log the final days of a
 * season for a week after it ends.
 */
export async function currentSeason(db: Db, now = new Date()) {
  const seasons = await db.select().from(season).orderBy(asc(season.startsOn));
  return seasons.find(
    (s) =>
      addDays(s.endsOn, s.backfillDays - 1) >= localToday(s.timezone, now),
  );
}

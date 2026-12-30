import { and, eq, ne, notExists, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { activity, activityRule, ao, season } from "@/db/schema";
import { removalHolds, syncStatus } from "./attendance";
import { GAUNTLET, gauntletListOpen } from "./awards";
import { daysBetween, lastLoggableDay, localToday } from "./dates";
import { longDay, shortDay } from "./log-lines";
import type { RosterRow } from "./organizer-view";

// What needs an organizer's attention, for Home. Six kinds, broken things first.

export const QUIET_DAYS = 10;

/** Whole days with nothing logged, once it is QUIET_DAYS or more. Null for everyone else. */
export function quietDays(
  p: { status: string; signedIn: boolean; lastDay: string | null; addedOn: string },
  s: { startsOn: string; endsOn: string },
  today: string,
): number | null {
  if (p.status !== "active" || !p.signedIn) return null;
  if (today < s.startsOn || today > s.endsOn) return null;
  const from = [p.lastDay ?? "", p.addedOn, s.startsOn].sort().at(-1)!;
  const days = daysBetween(from, today);
  return days >= QUIET_DAYS ? days : null;
}

export type Notice = { words: string; detail?: string; href: string };

type Season = typeof season.$inferSelect;

/** Only this read is caught: a sync that cannot be read is itself something to look at. */
async function attendanceNotice(db: Db, s: Season, now: Date): Promise<Notice | null> {
  // The daily run ends with the last day to log, so a quiet sync after it is not a fault.
  if (localToday(s.timezone, now) > lastLoggableDay(s)) return null;
  const href = "/organizer/attendance";
  let status;
  try {
    status = await syncStatus(db, s, now);
  } catch {
    return { words: "The attendance sync status could not be read", detail: "Check the attendance page", href };
  }
  if (!status.stale) return null;
  const detail =
    status.none || !status.lastRun
      ? "It has not worked since it was turned on"
      : `It last ran ${shortDay(localToday(s.timezone, status.lastRun.at))}`;
  return { words: "Attendance sync stopped", detail, href };
}

/** The Gauntlet is on offer and no AO would count for it. */
async function gauntletNotice(db: Db, s: Season, now: Date): Promise<Notice | null> {
  if (localToday(s.timezone, now) > s.endsOn) return null;
  const [line] = await db
    .select({ id: activity.id })
    .from(activity)
    .where(and(eq(activity.seasonId, s.id), eq(activity.slug, GAUNTLET), eq(activity.status, "published")));
  if (!line) return null;
  const [counted] = await db
    .select({ id: ao.id })
    .from(ao)
    .where(and(eq(ao.inGauntlet, true), eq(ao.active, true)))
    .limit(1);
  if (counted) return null;
  // The list changes on the first of a month, in the season's time zone.
  const [year, month] = localToday(s.timezone, now).split("-").map(Number);
  const nextFirst = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  const open = gauntletListOpen(now, s);
  // In the last month there is no day left to change it.
  if (!open && nextFirst > s.endsOn) return null;
  return {
    words: "No AOs count for the Gauntlet",
    detail: open ? "Pick them on the AOs page" : `The list opens again on ${longDay(nextFirst)}`,
    href: "/organizer/aos",
  };
}

/** A hidden special nobody has priced yet. Awards are paid by the app and are not asked about. */
async function unpriced(db: Db, s: Season): Promise<Notice[]> {
  const rows = await db
    .select({ id: activity.id, name: activity.name, startsOn: activity.startsOn })
    .from(activity)
    .where(
      and(
        eq(activity.seasonId, s.id),
        eq(activity.status, "draft"),
        ne(activity.kind, "award"),
        notExists(db.select({ one: sql`1` }).from(activityRule).where(eq(activityRule.activityId, activity.id))),
      ),
    )
    .orderBy(activity.sort, activity.name);
  return rows.map((r) => ({
    words: `${r.name} has no points yet`,
    detail: r.startsOn ? `It opens ${longDay(r.startsOn)}` : undefined,
    href: `/organizer/specials/${r.id}`,
  }));
}

export async function loadNotices(db: Db, s: Season | undefined, roster: RosterRow[], now = new Date()): Promise<Notice[]> {
  const notices: (Notice | null)[] = [];
  if (s) notices.push(await attendanceNotice(db, s, now));

  // Two sets can share rows, so they are not added up.
  const holds = (await removalHolds(db)).filter((h) => !h.accepted);
  if (holds.length)
    notices.push({
      words: holds.length > 1 ? `${holds.length} lists of attendance removals waiting` : `${holds[0].rows} attendance ${holds[0].rows === 1 ? "removal" : "removals"} waiting`,
      detail: "Check them, then accept",
      href: "/organizer/attendance",
    });

  if (s) notices.push(await gauntletNotice(db, s, now), ...(await unpriced(db, s)));

  const signedOut = roster.filter((r) => r.status === "active" && !r.signedIn).length;
  if (signedOut)
    notices.push({
      words: `${signedOut} PAX ${signedOut === 1 ? "has" : "have"} not signed in yet`,
      detail: "Remind them first. A new link stops the old one.",
      href: "/organizer/pax?show=signed-out",
    });
  if (s) {
    const today = localToday(s.timezone, now);
    const quiet = roster.filter((r) => quietDays(r, s, today) !== null).length;
    if (quiet)
      notices.push({
        words: `${quiet} PAX with nothing logged for ${QUIET_DAYS} days`,
        detail: "Worth a text",
        href: "/organizer/pax?show=quiet",
      });
  }
  return notices.filter((n) => n !== null);
}

import type { Db } from "@/db/client";
import type { Tier } from "@/db/schema";
import { lastLoggableDay, seasonPhase, type SeasonPhase } from "./dates";
import { loadHistory, loadLogView } from "./log-view";
import { goalTier, paceOf, recentNoPostDays, unclaimedOf, weekOf, type Pace, type Unclaimed, type WeekDay } from "./path";

export type PathView = {
  seasonId: string;
  phase: SeasonPhase;
  /** The last day a PAX may log. */
  lastDay: string;
  /** Days of the last week with no post, newest first; null on the first day. */
  recent: string[] | null;
  /** This week, Monday to Sunday. */
  week: WeekDay[];
  /** The goal tier, or null when the season has no tiers. */
  goal: Tier | null;
  tiers: Tier[];
  pace: Pace | null;
  unclaimed: { rows: Unclaimed[]; points: number };
  total: number;
  /** Live posts this PAX has, for the line under the total. */
  posts: number;
};

/**
 * What the path card on My page shows for one PAX. `goalCookie` is the raw
 * value of the device's goal cookie, checked against the season's tiers.
 * Null with no season.
 */
export async function loadPathView(
  db: Db,
  paxId: string,
  goalCookie: string | undefined,
  now = new Date(),
): Promise<PathView | null> {
  const [view, history] = await Promise.all([loadLogView(db, paxId, now), loadHistory(db, paxId, now)]);
  if (!history) return null;

  const { today, startsOn, endsOn, tiers, total, seasonId } = history;
  const lastDay = lastLoggableDay(history);
  // A closed log view (before the season opens) has no lines and no credits yet.
  const lines = view.state === "open" ? view.lines : [];
  const live = view.state === "open" ? view.live : [];
  const aos = view.state === "open" ? view.aos : [];
  const goal = goalTier(goalCookie, seasonId, tiers, total);

  return {
    seasonId,
    phase: seasonPhase(history, today),
    lastDay,
    recent: recentNoPostDays(live, history, today),
    week: weekOf(live, history, today),
    goal,
    tiers,
    pace: goal ? paceOf({ total, goal, today, startsOn, endsOn, lastDay }) : null,
    unclaimed: unclaimedOf(lines, live, aos, today),
    total,
    posts: live.filter((c) => c.isPost).length,
  };
}

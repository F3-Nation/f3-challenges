import type { Db } from "@/db/client";
import type { Tier } from "@/db/schema";
import { lastLoggableDay, seasonPhase, type SeasonPhase } from "./dates";
import { loadHistory } from "./log-view";
import { goalTier, paceOf, type Pace } from "./path";

export type PathView = {
  seasonId: string;
  phase: SeasonPhase;
  /** The last day a PAX may log. */
  lastDay: string;
  /** The goal tier, or null when the season has no tiers. */
  goal: Tier | null;
  tiers: Tier[];
  pace: Pace | null;
  total: number;
};

/**
 * What the goal on Me shows for one PAX. `goalCookie` is the raw value of the
 * device's goal cookie, checked against the season's tiers. Null with no season.
 */
export async function loadPathView(
  db: Db,
  paxId: string,
  goalCookie: string | undefined,
  now = new Date(),
): Promise<PathView | null> {
  const history = await loadHistory(db, paxId, now);
  if (!history) return null;

  const { today, startsOn, endsOn, tiers, total, seasonId } = history;
  const lastDay = lastLoggableDay(history);
  const goal = goalTier(goalCookie, seasonId, tiers, total);

  return {
    seasonId,
    phase: seasonPhase(history, today),
    lastDay,
    goal,
    tiers,
    pace: goal ? paceOf({ total, goal, today, startsOn, endsOn, lastDay }) : null,
    total,
  };
}

// Pure helpers for Path to Tier. No database here, so the browser can import
// it. Tier names, dates and caps all come from the season and rule rows: nothing
// in this file knows a tier name, an activity slug or a 2027 date.
import type { Tier } from "@/db/schema";
import { longDay } from "./log-lines";

const byPoints = (tiers: Tier[]) => [...tiers].sort((a, b) => a.points - b.points);

/** The highest tier at or below `points`. */
export function tierOf(points: number, tiers: Tier[]): string | null {
  return byPoints(tiers).filter((t) => points >= t.points).at(-1)?.name ?? null;
}

/** The first tier above `points`, and how far away it is. Null at the top. */
export function nextTier(
  points: number,
  tiers: Tier[],
): { name: string; points: number; away: number } | null {
  const next = byPoints(tiers).find((t) => t.points > points);
  return next ? { name: next.name, points: next.points, away: next.points - points } : null;
}

/**
 * The highest tier crossed going from `before` to `after` points, or null.
 * Only upward: a lower total never crosses anything, and a tier already held
 * at `before` is not crossed again.
 */
export function crossedTier(before: number, after: number, tiers: Tier[]): string | null {
  return byPoints(tiers).filter((t) => before < t.points && after >= t.points).at(-1)?.name ?? null;
}

/** How full each of the crest's three bars is. Bar 1 is the lowest tier. A season with fewer tiers leaves the rest empty. */
export function wingFill(total: number, tiers: Tier[]): [number, number, number] {
  const ladder = byPoints(tiers);
  const bar = (i: number) => {
    const t = ladder[i];
    if (!t) return 0;
    const from = i === 0 ? 0 : ladder[i - 1].points;
    return Math.max(0, Math.min(1, (total - from) / Math.max(1, t.points - from)));
  };
  return [bar(0), bar(1), bar(2)];
}

/** The line under the total. `posts` is how many live posts this PAX has. */
export function plateLine(total: number, tiers: Tier[], posts: number): string {
  const next = nextTier(total, tiers);
  const reached = tierOf(total, tiers);
  if (!next) return reached ? `${reached}, the top tier` : "Season total";
  if (total <= 0 && posts === 0) return "Your first post starts it";
  if (total < 10 && !reached) return `${posts} ${posts === 1 ? "post" : "posts"} in. ${next.name} is at ${next.points}`;
  return `${reached ? `${reached}. ` : ""}${next.away} to ${next.name}`;
}

/** The cookie that holds a PAX's goal on one device: `<seasonId>:<tier name>`. */
export const GOAL_COOKIE = "ic_goal";

/** A cookie value as the server stored it: percent-encoded once or twice. */
function readCookie(value: string): string {
  let text = value;
  for (let i = 0; i < 2 && text.includes("%"); i++) {
    try {
      text = decodeURIComponent(text);
    } catch {
      break;
    }
  }
  return text;
}

/**
 * The goal tier: the cookie's tier when it names one of this season's tiers,
 * else the next tier above total, else the top tier. Null when the season has
 * no tiers.
 */
export function goalTier(
  cookie: string | undefined,
  seasonId: string,
  tiers: Tier[],
  total: number,
): Tier | null {
  if (tiers.length === 0) return null;
  const prefix = `${seasonId}:`;
  const text = cookie ? readCookie(cookie) : "";
  if (text.startsWith(prefix)) {
    const named = tiers.find((t) => t.name === text.slice(prefix.length));
    if (named) return named;
  }
  const sorted = byPoints(tiers);
  return sorted.find((t) => t.points > total) ?? sorted[sorted.length - 1];
}

export type Pace =
  | { kind: "before" } // today < startsOn
  | { kind: "reached" }
  | { kind: "weekly"; gap: number; perWeek: number }
  | { kind: "final-week"; gap: number; by: string }
  | { kind: "grace"; gap: number; lastDay: string }; // endsOn < today <= last loggable day

/** Days from `from` to `to`, both plain dates. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * Required pace from day 1: perWeek = ceil(gap / (daysLeft / 7)), daysLeft
 * counting today through endsOn. Inside the last 7 days: "N more by endsOn".
 * After endsOn it is the gap and the last day to log. No projected date.
 */
export function paceOf(input: {
  total: number;
  goal: Tier;
  today: string;
  startsOn: string;
  endsOn: string;
  lastDay: string;
}): Pace {
  const { total, goal, today, startsOn, endsOn, lastDay } = input;
  if (today < startsOn) return { kind: "before" };
  const gap = goal.points - total;
  if (gap <= 0) return { kind: "reached" };
  if (today > endsOn) return { kind: "grace", gap, lastDay };
  const daysLeft = daysBetween(today, endsOn) + 1;
  if (daysLeft <= 7) return { kind: "final-week", gap, by: endsOn };
  return { kind: "weekly", gap, perWeek: Math.ceil((gap * 7) / daysLeft) };
}

/** A week's ask above this says nothing: it does not encourage anyone. */
const MOST_SAID = 10;

/**
 * One encouraging line about the pace to the goal, or null when the number in it
 * is above MOST_SAID. This line never compares with other PAX. That lives on Board.
 */
export function paceLine(pace: Pace, goal: string): string | null {
  switch (pace.kind) {
    case "before":
      return "The pace shows once the challenge opens.";
    case "reached":
      return `${goal} reached.`;
    case "weekly":
      return pace.perWeek > MOST_SAID
        ? null
        : `About ${pace.perWeek} ${pace.perWeek === 1 ? "point" : "points"} a week from here gets you to ${goal}.`;
    case "final-week":
      return pace.gap > MOST_SAID ? null : `${pace.gap} more by ${longDay(pace.by)} gets you to ${goal}.`;
    case "grace":
      return pace.gap > MOST_SAID ? null : `${pace.gap} more logged by ${longDay(pace.lastDay)} gets you to ${goal}.`;
  }
}

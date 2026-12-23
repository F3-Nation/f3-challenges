// Pure helpers for Path to Tier. No database here, so the browser can import
// it. Tier names, dates and caps all come from the season and rule rows: nothing
// in this file knows a tier name, an activity slug or a 2027 date.
import type { Tier } from "@/db/schema";
import { addDays, weekStart } from "./dates";
import { aosFor, isUsedUp, lineOn, progressText, type AoChoice, type LiveCredit, type LogLine } from "./log-lines";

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

/**
 * "Iron Clad 2027: 82 points so far, Silver reached. 18 to Gold." Built from
 * the season name, the total and the tiers, so it names no one and links to
 * nothing. `final` drops "so far" and the way to the next tier.
 */
export function progressSentence(input: { seasonName: string; total: number; tiers: Tier[]; final: boolean }): string {
  const { seasonName, total, tiers, final } = input;
  const points = `${total} ${total === 1 ? "point" : "points"}`;
  const reached = tierOf(total, tiers);
  const next = final ? null : nextTier(total, tiers);
  const head = `${seasonName}: ${points}${final ? "" : " so far"}`;
  return `${head}${reached ? `, ${reached} reached` : ""}.${next ? ` ${next.away} to ${next.name}.` : ""}`;
}

/** How many days back My page looks for a day with no post. */
export const RECENT_DAYS = 7;

/**
 * Days in the RECENT_DAYS before today, inside the season, with no live post.
 * Newest first. Today is never listed. In the grace days the look-back is the
 * last days of the season itself. Null when none of those days is a season
 * day yet (the first day), so there is nothing to praise or list.
 */
export function recentNoPostDays(
  live: Pick<LiveCredit, "day" | "isPost">[],
  s: { startsOn: string; endsOn: string },
  today: string,
): string[] | null {
  const posted = new Set(live.filter((c) => c.isPost).map((c) => c.day));
  const days: string[] = [];
  let checked = false;
  for (let i = 1; i <= RECENT_DAYS; i++) {
    const day = addDays(today, -i);
    if (day < s.startsOn || day > s.endsOn) continue;
    checked = true;
    if (!posted.has(day)) days.push(day);
  }
  return checked ? days : null;
}

export type WeekDay = {
  day: string;
  /** posted: a live post. open: a past day with none. today: none yet. later: not here yet. off: outside the season. */
  state: "posted" | "open" | "today" | "later" | "off";
};

/** Monday to Sunday of the week that holds `today`, and how each day stands for a post. */
export function weekOf(
  live: Pick<LiveCredit, "day" | "isPost">[],
  s: { startsOn: string; endsOn: string },
  today: string,
): WeekDay[] {
  const posted = new Set(live.filter((c) => c.isPost).map((c) => c.day));
  const state = (day: string): WeekDay["state"] => {
    if (day < s.startsOn || day > s.endsOn) return "off";
    if (posted.has(day)) return "posted";
    if (day === today) return "today";
    return day < today ? "open" : "later";
  };
  const monday = weekStart(today);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((day) => ({ day, state: state(day) }));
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

export type Unclaimed = {
  id: string;
  name: string;
  /** What is still open, or null when the rule pays 0, so no number is shown. */
  points: number | null;
  left: number;
  /** The day the link opens. Never a deadline. */
  openDay: string;
  /** A counter's "37 of 100 miles". Null for the rest. */
  progress: string | null;
};

/**
 * Points still open from lines the rule version in force allows a finite
 * number of times: claims with a seasonCap or a season cap period (lifetime
 * max = min(seasonCap ?? Infinity, capPeriod === "season" ? capCount : Infinity),
 * minus live credits), and counters not at target and not awardRemoved.
 * Award and habit lines are left out.
 *
 * openDay is the latest day from line.from to min(line.to, today) that still
 * has capacity under the ordinary form's cap logic: lineOn(line, day) is not
 * null and isUsedUp is false. A line with an AO and a per-AO cap is judged on
 * full that day only when every AO it offers is full. A line
 * with no such day is left out. points is what the rule pays on openDay per
 * claim, times left; null when that rule pays 0.
 */
export function unclaimedOf(
  lines: LogLine[],
  live: LiveCredit[],
  aos: AoChoice[],
  today: string,
): { rows: Unclaimed[]; points: number } {
  const rows: Unclaimed[] = [];
  for (const line of lines) {
    if (line.kind === "award") continue;
    if (line.kind === "counter" && (line.awardRemoved || line.rules.length === 0)) continue;
    const mine = live.filter((c) => c.activityId === line.id);
    const last = line.to < today ? line.to : today;
    for (let day = last; day >= line.from; day = addDays(day, -1)) {
      const dayLine = lineOn(line, day);
      if (!dayLine) continue;
      if (line.kind === "counter") {
        if (dayLine.target === null || line.soFar >= dayLine.target) break;
        rows.push({
          id: line.id,
          name: line.name,
          points: dayLine.points > 0 ? dayLine.points : null,
          left: 1,
          openDay: day,
          progress: progressText({ soFar: line.soFar, target: dayLine.target, unit: line.unit }),
        });
        break;
      }
      const max = Math.min(
        dayLine.seasonCap ?? Infinity,
        dayLine.capPeriod === "season" ? dayLine.capCount : Infinity,
      );
      // A habit line has no lifetime limit, so there is nothing left to claim.
      if (max === Infinity) break;
      const left = max - mine.length;
      if (left <= 0) break;
      const places = line.aoKind && dayLine.perAo ? aosFor(line, aos) : [];
      const used =
        places.length > 0
          ? places.every((a) => isUsedUp(dayLine, live, day, a.id))
          : isUsedUp(dayLine, live, day, null);
      if (used) continue;
      rows.push({
        id: line.id,
        name: line.name,
        points: dayLine.points > 0 ? dayLine.points * left : null,
        left,
        openDay: day,
        progress: null,
      });
      break;
    }
  }
  return { rows, points: rows.reduce((sum, r) => sum + (r.points ?? 0), 0) };
}

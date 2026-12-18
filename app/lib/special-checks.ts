// The checks a new price must pass, with no database, so the editor can run
// them in the browser before it asks to confirm. The server runs them too.
import type { CapPeriod } from "./claim-key";
import { isRealDate } from "./dates";
import { longDay } from "./log-lines";

export const NAME_MAX = 80;
export const HINT_MAX = 300;
export const POINTS_MAX = 100;
export const CAP_COUNT_MAX = 20;
const PERIODS: CapPeriod[] = ["day", "week", "month", "season"];

export const POINTS_MESSAGE = `Enter a whole number from 0 to ${POINTS_MAX}.`;
export const CAP_COUNT_MESSAGE = `Enter how many times it counts, from 1 to ${CAP_COUNT_MAX}.`;
export const ALREADY_LOGGED = "PAX have already logged this one, so new points can start tomorrow at the earliest.";

export type RuleInput = {
  points: number;
  capCount: number;
  capPeriod: CapPeriod;
  /** The first day these points count for. */
  effectiveFrom: string;
};

type SeasonDays = { name: string; startsOn: string; endsOn: string };

/** The first thing wrong with the numbers and date of a new price, or null. */
export function checkRule(r: RuleInput): string | null {
  if (!Number.isInteger(r.points) || r.points < 0 || r.points > POINTS_MAX) return POINTS_MESSAGE;
  if (!Number.isInteger(r.capCount) || r.capCount < 1 || r.capCount > CAP_COUNT_MAX) return CAP_COUNT_MESSAGE;
  if (!PERIODS.includes(r.capPeriod)) return "Pick how often it counts.";
  if (!isRealDate(r.effectiveFrom)) return "Pick a date.";
  return null;
}

/** As checkRule, and the start must be a day of the season. Whether PAX have logged it is checked apart. */
export function ruleProblem(r: RuleInput, s: SeasonDays): string | null {
  const bad = checkRule(r);
  if (bad) return bad;
  if (r.effectiveFrom < s.startsOn || r.effectiveFrom > s.endsOn)
    return `Pick a date from ${longDay(s.startsOn)} to ${longDay(s.endsOn)}, the days of ${s.name}.`;
  return null;
}

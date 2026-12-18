// The checks a new price must pass, with no database, so the editor can run
// them in the browser before it asks to confirm. The server runs them too.
import type { CapPeriod } from "./claim-key";
import { isRealDate } from "./dates";
import { amountWithUnit, longDay } from "./log-lines";

export const NAME_MAX = 80;
export const HINT_MAX = 300;
export const POINTS_MAX = 100;
export const CAP_COUNT_MAX = 20;
export const UNIT_MAX = 20;
export const TARGET_MAX = 100000;
const PERIODS: CapPeriod[] = ["day", "week", "month", "season"];

export const POINTS_MESSAGE = `Enter a whole number from 0 to ${POINTS_MAX}.`;
export const CAP_COUNT_MESSAGE = `Enter how many times it counts, from 1 to ${CAP_COUNT_MAX}.`;
export const UNIT_MESSAGE = `Enter the unit in letters, like miles, up to ${UNIT_MAX} characters.`;
export const TARGET_MESSAGE = `Enter a target, a whole number from 1 to ${TARGET_MAX}.`;
export const NO_TARGET_ON_TAP = "Only a challenge that adds up to a target has a target.";
export const TYPE_LOCKED = "The type cannot change once points are set. Make a new special instead.";
export const ALREADY_LOGGED = "PAX have already logged this one, so new points can start tomorrow at the earliest.";
export const TYPE_UNSAVED = "Press Save type first. The points follow the saved type.";
export const TYPE_CHANGED = "The type changed since this page opened. Reload the page and look again.";

export type RuleInput = {
  points: number;
  capCount: number;
  capPeriod: CapPeriod;
  /** The first day these points count for. */
  effectiveFrom: string;
  /** How much a counter adds up to before it pays. Left out for the rest. */
  target?: number | null;
};

type SeasonDays = { name: string; startsOn: string; endsOn: string };

/** The first thing wrong with the numbers and date of a new price, or null. */
export function checkRule(r: RuleInput): string | null {
  if (!Number.isInteger(r.points) || r.points < 0 || r.points > POINTS_MAX) return POINTS_MESSAGE;
  if (!Number.isInteger(r.capCount) || r.capCount < 1 || r.capCount > CAP_COUNT_MAX) return CAP_COUNT_MESSAGE;
  if (!PERIODS.includes(r.capPeriod)) return "Pick how often it counts.";
  if (!isRealDate(r.effectiveFrom)) return "Pick a date.";
  const target = r.target ?? null;
  if (target !== null && (!Number.isInteger(target) || target < 1 || target > TARGET_MAX)) return TARGET_MESSAGE;
  return null;
}

/** What a counter is counted in, such as "miles": letters, spaces and dashes. */
export function unitProblem(unit: string): string | null {
  const u = unit.trim();
  return /^[A-Za-z][A-Za-z -]*$/.test(u) && u.length <= UNIT_MAX ? null : UNIT_MESSAGE;
}

/**
 * Once PAX have logged a counter, a new target may stay the same or go up, but
 * never below the highest target it has had. Lowering it would leave a PAX
 * already past the new target unpaid until they log again, and an undo could
 * then take back an award they still earned. Voided amounts count as logged.
 */
export function lowerTargetProblem(
  target: number | null,
  earlier: (number | null)[],
  logged: boolean,
  unit: string | null,
): string | null {
  if (!logged || target === null) return null;
  const highest = Math.max(0, ...earlier.filter((t): t is number => t !== null));
  return target < highest
    ? `PAX have already logged this one, so the target can stay at ${amountWithUnit(highest, unit)} or go up, not down.`
    : null;
}

/** As checkRule, and the start must be a day of the season. Whether PAX have logged it is checked apart. */
export function ruleProblem(r: RuleInput, s: SeasonDays): string | null {
  const bad = checkRule(r);
  if (bad) return bad;
  if (r.effectiveFrom < s.startsOn || r.effectiveFrom > s.endsOn)
    return `Pick a date from ${longDay(s.startsOn)} to ${longDay(s.endsOn)}, the days of ${s.name}.`;
  return null;
}

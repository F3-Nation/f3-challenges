// The checks a new price must pass, with no database, so the editor can run
// them in the browser before it asks to confirm. The server runs them too.
import type { CapPeriod } from "./claim-key";
import { addDays, isRealDate } from "./dates";
import { amountWithUnit, longDay, rulesOn } from "./log-lines";

export const NAME_MAX = 80;
export const HINT_MAX = 300;
export const POINTS_MAX = 100;
export const CAP_COUNT_MAX = 20;
export const UNIT_MAX = 20;
export const TARGET_MAX = 100000;
export const WEIGHT_LOSS_MAX = 100;
const PERIODS: CapPeriod[] = ["day", "week", "month", "season"];

export const POINTS_MESSAGE = `Enter a whole number from 0 to ${POINTS_MAX}.`;
export const CAP_COUNT_MESSAGE = `Enter how many times it counts, from 1 to ${CAP_COUNT_MAX}.`;
export const UNIT_MESSAGE = `Enter the unit in letters, like miles, up to ${UNIT_MAX} characters.`;
export const TARGET_MESSAGE = `Enter a target, a whole number from 1 to ${TARGET_MAX}.`;
export const NO_TARGET_ON_TAP = "Only a challenge that adds up to a target has a target.";
export const DAILY_LIMIT_MESSAGE = `Enter the most that counts each day, a whole number from 1 to ${TARGET_MAX}, or leave it empty.`;
export const DAILY_LIMIT_PAID =
  "A PAX already has the points for this one, so the daily limit cannot change. If that was a mistake, undo it on their page first.";
export const WEIGHT_LOSS_MESSAGE = `Enter the pounds to lose, a whole number from 1 to ${WEIGHT_LOSS_MAX}, or leave it empty.`;
export const WEIGHT_NEEDS_ONCE = "Weight tracking works only on a one-tap special that counts once per season, with no AO.";
export const WEIGHT_NEEDS_NEW =
  "This special has had a limit other than once per season, so it cannot track weight. Make a new special instead.";
export const WEIGHTS_IN = "PAX have already entered weights for this one, so the pounds to lose cannot change.";
export const TYPE_LOCKED = "The type cannot change once points are set. Make a new special instead.";
export const ALREADY_LOGGED = "PAX have already logged this one, so new points can start tomorrow at the earliest.";
export const SET_POINTS_FIRST = "Set points before it goes live.";
export const SAVED_BEFORE = "Your first press already saved this special. Go back to Specials and open it to change it.";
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

/** A rule version, as far as its target goes. */
type TargetVersion = { version: number; effectiveFrom: string; target: number | null };

/** The version PAX are paid by on `day`: latest start on or before it, then highest version. */
function inForceOn(versions: TargetVersion[], day: string): TargetVersion | undefined {
  return rulesOn(versions.map((v) => ({ ...v, activityId: "" })), day).get("");
}

/** The first day of the season whose target in force is below the day before's, or null. */
function firstDrop(versions: TargetVersion[], s: { startsOn: string; endsOn: string }) {
  // Only a start can change the target in force, so only those days are compared.
  const starts = [...new Set(versions.map((v) => v.effectiveFrom))].filter((d) => d > s.startsOn && d <= s.endsOn).sort();
  let before = inForceOn(versions, s.startsOn)?.target ?? null;
  for (const day of starts) {
    const after = inForceOn(versions, day)?.target ?? null;
    if (before !== null && after !== null && after < before) return { day, before, after };
    before = after ?? before;
  }
  return null;
}

/**
 * A counter's target in force never goes down from one day to the next, before
 * or after PAX log. A drop would leave a PAX already past the new target unpaid
 * until they log again, and an undo could take back an award they still earned.
 * Every day of the season is checked, so later changes to the counter's own
 * days cannot uncover a drop. A version that replaces another from the same
 * start may be lower, since no day uses the old one. `earliest` is the first
 * day the new version may start.
 */
export function targetDropProblem(
  versions: TargetVersion[],
  added: { effectiveFrom: string; target: number },
  s: { startsOn: string; endsOn: string },
  earliest: string,
  unit: string | null,
): string | null {
  const version = Math.max(0, ...versions.map((v) => v.version)) + 1;
  const startingOn = (effectiveFrom: string) => [...versions, { version, effectiveFrom, target: added.target }];
  const drop = firstDrop(startingOn(added.effectiveFrom), s);
  if (!drop) return null;
  const said = `That would lower the target on ${longDay(drop.day)}.`;
  // Lower than the day before it starts: go no lower, or replace that version from its start.
  // Higher than the next version: go no higher, or start with that one.
  const fix =
    drop.day === added.effectiveFrom
      ? { bound: `at least ${amountWithUnit(drop.before, unit)}`, from: inForceOn(versions, addDays(drop.day, -1))?.effectiveFrom }
      : inForceOn(startingOn(added.effectiveFrom), addDays(drop.day, -1))?.version === version
        ? { bound: `at most ${amountWithUnit(drop.after, unit)}`, from: drop.day }
        : null;
  if (!fix) return said;
  const from = fix.from && fix.from >= earliest && !firstDrop(startingOn(fix.from), s) ? `, or start it on ${longDay(fix.from)}` : "";
  return `${said} Pick a target of ${fix.bound}${from}.`;
}

/** As checkRule, and the start must be a day of the season. Whether PAX have logged it is checked apart. */
export function ruleProblem(r: RuleInput, s: SeasonDays): string | null {
  const bad = checkRule(r);
  if (bad) return bad;
  if (r.effectiveFrom < s.startsOn || r.effectiveFrom > s.endsOn)
    return `Pick a date from ${longDay(s.startsOn)} to ${longDay(s.endsOn)}, the days of ${s.name}.`;
  return null;
}

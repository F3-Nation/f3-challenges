// The key test's go or no-go lines and the shapes the attendance page shows.
// No database and no F3 Nation here, so the page's browser code can use it.

export type KeyTest = {
  /** Not-closed workouts with a PAX count above 0. The base of the first and third checks. */
  counted: number;
  withRows: number;
  /** Middle value of attendance rows divided by PAX count, or null with no workouts. */
  medianRatio: number | null;
  oneQ: number;
  /** F3 names seen with more than one user id. */
  nameConflicts: number;
};

export type Check = { label: string; value: string; go: boolean };

const percent = (part: number, whole: number) => (whole ? part / whole : 0);
const shown = (part: number, whole: number) => `${Math.round(percent(part, whole) * 100)}% (${part} of ${whole})`;

/** The go or no-go lines. The thresholds are a judgment call, not measured. */
export function keyChecks(t: KeyTest): Check[] {
  return [
    {
      label: "Workouts with a PAX count that have at least one attendance row",
      value: shown(t.withRows, t.counted),
      go: t.counted > 0 && percent(t.withRows, t.counted) >= 0.9,
    },
    {
      label: "Attendance rows divided by PAX count, middle value",
      value: t.medianRatio === null ? "none" : t.medianRatio.toFixed(2),
      go: t.medianRatio !== null && t.medianRatio >= 0.7,
    },
    {
      label: "Workouts with exactly one Q",
      value: shown(t.oneQ, t.counted),
      go: t.counted > 0 && percent(t.oneQ, t.counted) >= 0.9,
    },
    {
      label: "The same F3 name keeps the same user id",
      value: t.nameConflicts ? `${t.nameConflicts} ${t.nameConflicts === 1 ? "name has" : "names have"} more than one id` : "no conflicts",
      go: t.nameConflicts === 0,
    },
    // A changed or unreadable answer fails the whole test, so a result means every response was read.
    { label: "Every response matched the expected shape", value: "yes", go: true },
  ];
}

/** An F3 user at recent workouts whom no PAX is linked to. Shown, never stored. */
export type Candidate = {
  userId: number;
  f3Name: string;
  workouts: number;
  /** The PAX typed on the backblasts of the workouts this account was at. */
  likely?: { paxId: string; shared: number };
};

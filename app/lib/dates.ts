// Dates are plain YYYY-MM-DD strings in the season's time zone. They compare
// correctly as strings. Never build one from a UTC timestamp.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** With no season to say otherwise, the challenge runs on Central time. */
export const CENTRAL = "America/Chicago";

export function localToday(timezone: string, now = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(now);
}

/** A moment as an organizer reads it, such as "Dec 17, 4:38 PM CST". Never UTC. */
export function localTime(at: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: CENTRAL,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(at);
}

export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function isRealDate(day: string): boolean {
  return (
    ISO_DATE.test(day) &&
    !Number.isNaN(Date.parse(`${day}T00:00:00Z`)) &&
    addDays(day, 0) === day
  );
}

/** Monday of the week that holds `day`. */
export function weekStart(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 is Sunday
  return addDays(day, -((weekday + 6) % 7));
}

/** First and last day a PAX may log today: 7 dates including today. */
export function editableWindow(
  s: { startsOn: string; endsOn: string; backfillDays: number },
  today: string,
): { from: string; to: string } {
  const floor = addDays(today, 1 - s.backfillDays);
  return {
    from: floor > s.startsOn ? floor : s.startsOn,
    to: today < s.endsOn ? today : s.endsOn,
  };
}

/** Whether the season's date has moved past the day a page was rendered for. */
export function dayHasTurned(renderedFor: string, timezone: string, now = new Date()): boolean {
  return localToday(timezone, now) !== renderedFor;
}

/** The reason a log or undo gets when its page was drawn for a day that has passed. */
export const NEW_DAY = "new-day";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The wall clock in `timezone` at `now`, read as if it were UTC. */
function wallClock(timezone: string, now: Date): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
      .formatToParts(now)
      .map((p) => [p.type, Number(p.value)]),
  );
  return (
    Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) +
    now.getUTCMilliseconds()
  );
}

/** Milliseconds from `now` to the next midnight in `timezone`, daylight saving included. */
export function msToNextMidnight(timezone: string, now = new Date()): number {
  const wall = wallClock(timezone, now);
  const guess = DAY_MS - (wall % DAY_MS);
  // When the zone's offset changes before midnight, the wall clock jumps by the change.
  const later = new Date(now.getTime() + guess);
  const shift = wallClock(timezone, later) - later.getTime() - (wall - now.getTime());
  return guess - shift;
}

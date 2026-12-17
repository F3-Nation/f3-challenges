// Dates are plain YYYY-MM-DD strings in the season's time zone. They compare
// correctly as strings. Never build one from a UTC timestamp.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function localToday(timezone: string, now = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(now);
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

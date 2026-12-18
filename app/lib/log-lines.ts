// Pure helpers for the log screen. No database here, so the browser can import it.
import { periodKey, type CapPeriod } from "./claim-key";
import { addDays, editableWindow } from "./dates";

export type LogLine = {
  id: string;
  slug: string;
  name: string;
  hint: string;
  section: "core" | "special";
  kind: "claim" | "award" | "counter";
  aoKind: "any_post" | "outpost" | null;
  noteRequired: boolean;
  points: number;
  capCount: number;
  capPeriod: CapPeriod;
  perAo: boolean;
  seasonCap: number | null;
  /** First and last day this line is open. */
  from: string;
  to: string;
  /** A counter's unit and target, and how much this PAX has added. Null and 0 for the rest. */
  unit: string | null;
  target: number | null;
  soFar: number;
};

export type LiveCredit = { activityId: string; aoId: string | null; day: string };
export type AoChoice = { id: string; name: string; kind: "regular" | "black_ops" | "outpost" };
export type DayChoice = { day: string; label: string };

/** The AOs a line accepts: Outpost lines take Outposts only, the rest take none. */
export function aosFor(line: Pick<LogLine, "aoKind">, aos: AoChoice[]): AoChoice[] {
  return aos.filter((a) => (line.aoKind === "outpost") === (a.kind === "outpost"));
}

/**
 * Whether a tap would be refused as used up. This repeats the cap rules in
 * `credit` so the button can say "Logged". The server decides either way.
 */
export function isUsedUp(
  line: Pick<LogLine, "id" | "capCount" | "capPeriod" | "perAo" | "seasonCap">,
  live: LiveCredit[],
  day: string,
  aoId: string | null,
): boolean {
  const mine = live.filter((c) => c.activityId === line.id);
  if (line.seasonCap !== null && mine.length >= line.seasonCap) return true;
  const key = periodKey(line.capPeriod, day);
  const same = mine.filter(
    (c) => periodKey(line.capPeriod, c.day) === key && (!line.perAo || c.aoId === aoId),
  );
  return same.length >= line.capCount;
}

/** A line is used up when every place it could be logged at is used up. */
export function isLoggedOut(
  line: LogLine,
  live: LiveCredit[],
  day: string,
  aos: AoChoice[],
  selectedAo: string,
): boolean {
  // A counter always takes more. Its one award is not a limit on adding.
  if (line.kind === "counter") return false;
  if (!line.aoKind) return isUsedUp(line, live, day, null);
  if (line.aoKind === "any_post") return !!selectedAo && isUsedUp(line, live, day, selectedAo);
  const places = aosFor(line, aos);
  return places.length > 0 && places.every((a) => isUsedUp(line, live, day, a.id));
}

export function capText(r: Pick<LogLine, "capCount" | "capPeriod" | "perAo" | "seasonCap">): string {
  const count = r.capCount === 1 ? "Once" : `${r.capCount} times`;
  const per = { day: "a day", week: "a week", month: "a month", season: "this season" }[r.capPeriod];
  const where = r.perAo ? " per AO" : "";
  const limit = r.seasonCap !== null ? `, up to ${r.seasonCap} this season` : "";
  return `${count}${where} ${per}${limit}`;
}

/** "1,250" or "2.5": an amount as PAX typed it, with at most two decimals. */
export function amountText(n: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(n);
}

type CountWords = Pick<LogLine, "kind" | "unit" | "target" | "capCount" | "capPeriod" | "perAo" | "seasonCap">;

/** How often a line pays: "Once a day", or for a counter, "Once you reach 100 miles". */
export function countText(line: CountWords): string {
  if (line.kind === "counter" && line.target !== null) return `Once you reach ${amountText(line.target)} ${line.unit ?? ""}`.trim();
  return capText(line);
}

/** "37 of 100 miles". */
export function progressText(line: Pick<LogLine, "soFar" | "target" | "unit">): string {
  return `${amountText(line.soFar)} of ${amountText(line.target ?? 0)} ${line.unit ?? ""}`.trim();
}

/** "January 1", from a plain date. */
export function longDay(day: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" }).format(
    new Date(`${day}T00:00:00Z`),
  );
}

/** "Mon Jan 4", from a plain date. */
export function shortDay(day: string): string {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00Z`));
}

/** The days a PAX may log, newest first, with weekday names. */
export function dayChoices(from: string, to: string, today: string): DayChoice[] {
  const days: DayChoice[] = [];
  for (let day = to; day >= from; day = addDays(day, -1)) {
    const name = day === today ? "Today" : day === addDays(today, -1) ? "Yesterday" : null;
    const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format(
      new Date(`${day}T00:00:00Z`),
    );
    // Short enough to fit a 390 px select beside the AO select.
    days.push({ day, label: name ? `${name}, ${weekday}` : shortDay(day) });
  }
  return days;
}

/** The newest rule for each line that is in force on `day`. */
export function rulesOn<R extends { activityId: string; effectiveFrom: string; version: number }>(
  rules: R[],
  day: string,
): Map<string, R> {
  const inForce = new Map<string, R>();
  for (const r of rules) {
    if (r.effectiveFrom > day) continue;
    const best = inForce.get(r.activityId);
    const newer =
      !best ||
      r.effectiveFrom > best.effectiveFrom ||
      (r.effectiveFrom === best.effectiveFrom && r.version > best.version);
    if (newer) inForce.set(r.activityId, r);
  }
  return inForce;
}

/**
 * The day whose rules the scorecard shows: the last day a PAX may log, or the
 * season's first day before it opens, when no rule is in force yet.
 */
export function scorecardDay(
  s: { startsOn: string; endsOn: string; backfillDays: number },
  today: string,
): string {
  return today < s.startsOn ? s.startsOn : editableWindow(s, today).to;
}

/** The hint under a line. Award lines say once that organizers award them. */
export function lineHint(line: { kind: string; hint: string }): string {
  if (line.kind !== "award" || /organizers award/i.test(line.hint)) return line.hint;
  return `${line.hint} Organizers award this one.`.trim();
}

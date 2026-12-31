// Pure helpers for the log screen. No database here, so the browser can import it.
import { periodKey, type CapPeriod } from "./claim-key";
import { addDays, daysBetween, editableWindow, weekStart, type SeasonDays } from "./dates";

/** One version of a line's rule: what it pays and how often, from `effectiveFrom`. */
export type LineRule = {
  activityId: string;
  effectiveFrom: string;
  version: number;
  points: number;
  capCount: number;
  capPeriod: CapPeriod;
  perAo: boolean;
  seasonCap: number | null;
  target: number | null;
};

/** A PAX's live amounts on one day. `undoId` is the newest one they added themselves. */
export type DayAmount = { day: string; amount: number; undoId: string | null };

export type LogLine = {
  id: string;
  slug: string;
  name: string;
  hint: string;
  section: "core" | "special";
  kind: "claim" | "award" | "counter";
  aoKind: "any_post" | "outpost" | null;
  noteRequired: boolean;
  /** Counts toward 6 Pack days. The post line is found by this, never by its slug. */
  isPost: boolean;
  /** First and last day this line is open. */
  from: string;
  to: string;
  /** A counter's unit, and how much this PAX has added. Null and 0 for the rest. */
  unit: string | null;
  soFar: number;
  /** The most of one day that counts toward a counter's target. Null when all of it does. */
  dailyLimit: number | null;
  /** With a daily limit: what this PAX added on each day, oldest first. */
  amounts: DayAmount[];
  /** An organizer took this counter's award away from this PAX, so it does not pay again. */
  awardRemoved: boolean;
  /** Every version of this line's rule. Read them for a day with `lineOn`. */
  rules: LineRule[];
};

/**
 * The post line: the first core line that counts as a post and takes any AO,
 * in the order the loader gives (the organizers' sort order). Found by data,
 * never by slug, because another region's scorecard names it differently.
 */
export function postLineOf<L extends Pick<LogLine, "isPost" | "section" | "aoKind">>(lines: L[]): L | undefined {
  return lines.find((l) => l.isPost && l.section === "core" && l.aoKind === "any_post");
}

/** The line a post at an Outpost logs, found by data like the post line. */
export function outpostLineOf<L extends Pick<LogLine, "isPost" | "section" | "aoKind">>(lines: L[]): L | undefined {
  return lines.find((l) => l.isPost && l.section === "core" && l.aoKind === "outpost");
}

/** The line the button logs: the Outpost line at an Outpost, else the post line. */
export function mainLineFor(ao: AoChoice, lines: LogLine[]): LogLine | undefined {
  return ao.kind === "outpost" ? outpostLineOf(lines) : postLineOf(lines);
}

/** A line as it stands on one day: its rule then, with the price and caps filled in. */
export type DayLine = LogLine & Omit<LineRule, "activityId" | "effectiveFrom" | "version">;

function withRule(line: LogLine, rule: LineRule): DayLine {
  return {
    ...line,
    points: rule.points,
    capCount: rule.capCount,
    capPeriod: rule.capPeriod,
    perAo: rule.perAo,
    seasonCap: rule.seasonCap,
    target: rule.target,
  };
}

/**
 * A line as it stands on `day`: its rule then, or null when it has no rule that
 * day or the day is outside its dates. The ledger stays the authority on what
 * is written; this only decides what the form draws.
 */
export function lineOn(line: LogLine, day: string): DayLine | null {
  if (day < line.from || day > line.to) return null;
  const rule = rulesOn(line.rules, day).get(line.id);
  return rule ? withRule(line, rule) : null;
}

/**
 * A line as its newest rule has it, to draw a row on a day it is not open. The
 * loader sends no rule that starts after the newest day a PAX may pick, so this
 * is the price in force then. Null with no rule at all.
 */
export function lineNewest(line: LogLine): DayLine | null {
  const rule = rulesOn(line.rules, "9999-12-31").get(line.id);
  return rule ? withRule(line, rule) : null;
}

/** A live credit of this PAX. `isPost` says its line counts as a post, so a day with one is a day posted. */
export type LiveCredit = {
  id: string;
  activityId: string;
  aoId: string | null;
  day: string;
  isPost: boolean;
  source: "pax" | "organizer" | "f3nation" | "form" | "evaluator";
  /** What the ledger row paid. */
  points: number;
};
/**
 * What a ledger row was, in words: the challenge, "target reached" for a
 * counter's award, and never more than who made it for a correction. Me,
 * another PAX's page and the organizer's history all name rows with it.
 */
export function entryName(
  kind: "credit" | "progress" | "adjust",
  lineName: string | null,
  lineKind: string | null,
): string {
  if (kind === "adjust") return "Correction by an organizer";
  const name = lineName ?? "Entry";
  return lineKind === "counter" && kind === "credit" ? `${name}, target reached` : name;
}

/** Who logged a row the PAX did not tap themselves. Only their own taps can be undone. */
export const LOGGED_BY: Partial<Record<LiveCredit["source"], string>> = {
  organizer: "Logged by an organizer",
  f3nation: "From the backblast",
  form: "From the form",
};
export type AoChoice = { id: string; name: string; kind: "regular" | "black_ops" | "outpost"; meetsOn: number[] | null };
export type DayChoice = { day: string; label: string };

/** The AOs a line accepts: Outpost lines take Outposts only, the rest take none. */
export function aosFor(line: Pick<LogLine, "aoKind">, aos: AoChoice[]): AoChoice[] {
  return aos.filter((a) => (line.aoKind === "outpost") === (a.kind === "outpost"));
}

/** Whether an AO meets on `day`. Null (not set yet) is treated as any day. 0 is Sunday. */
export function meetsOn(ao: Pick<AoChoice, "meetsOn">, day: string): boolean {
  return ao.meetsOn === null || ao.meetsOn.includes(new Date(`${day}T00:00:00Z`).getUTCDay());
}

/** The AOs to offer on `day`: those that meet, or all of them when the PAX asked. */
export function aosOn(aos: AoChoice[], day: string, showAll: boolean): AoChoice[] {
  return showAll ? aos : aos.filter((a) => meetsOn(a, day));
}

/** The default AO for `day`: the newest recent one that is offered. */
export function defaultAoFor(recentAoIds: string[], offered: AoChoice[]): string | null {
  return recentAoIds.find((id) => offered.some((a) => a.id === id)) ?? null;
}

/** The AO the button logs at. Never an Outpost unless this PAX picked it or posted there that day. */
export function aoForDay({
  picked,
  day,
  live,
  recentAoIds,
  aos,
}: {
  picked: string | undefined; // what this PAX picked for this day on this screen
  day: string;
  live: LiveCredit[]; // newest first
  recentAoIds: string[]; // newest first, never an Outpost
  aos: AoChoice[];
}): AoChoice | null {
  const byId = (id: string | null | undefined) => aos.find((a) => a.id === id);
  const posted = live.find((c) => c.day === day && c.isPost && byId(c.aoId));
  const usual = aos.filter((a) => a.kind !== "outpost" && meetsOn(a, day));
  return byId(picked) ?? byId(posted?.aoId) ?? byId(defaultAoFor(recentAoIds, usual)) ?? null;
}

export type PlacedLines = { common: LogLine[]; more: LogLine[]; goals: LogLine[] };

/**
 * Where each line goes under the main button. Leaves out the post line, the
 * Outpost line and award lines. goals: counters, and lines whose newest rule
 * pays per season. common: the first four of the remaining core lines that are
 * not posts, in the organizers' order. more: everything else. All by data,
 * never by slug, so another season's scorecard works.
 */
export function placeLines(lines: LogLine[]): PlacedLines {
  const main = [postLineOf(lines), outpostLineOf(lines)];
  const rest = lines.filter((l) => l.kind !== "award" && !main.includes(l));
  const goals = rest.filter((l) => l.kind === "counter" || lineNewest(l)?.capPeriod === "season");
  const others = rest.filter((l) => !goals.includes(l));
  const common = others.filter((l) => l.section === "core" && !l.isPost).slice(0, 4);
  return { common, more: others.filter((l) => !common.includes(l)), goals };
}

export type GoalState =
  | { kind: "done"; day: string; points: number; entryId: string | null } // entryId only for the PAX's own tap
  | { kind: "open"; line: DayLine; logged: string | null } // "1 of 3 logged", when it counts more than once
  | { kind: "other-day"; dates: string; pick: string };

/** How a season goal stands with `day` picked. `live` is newest first. */
export function goalState(line: LogLine, live: LiveCredit[], day: string): GoalState {
  const mine = live.filter((c) => c.activityId === line.id);
  const rule = lineNewest(line);
  // A counter pays once. A per-AO limit counts each AO apart, so only a season cap ends it.
  const most =
    line.kind === "counter" || !rule
      ? 1
      : Math.min(rule.perAo ? Infinity : rule.capCount, rule.seasonCap ?? Infinity);
  if (mine.length >= most) {
    const [last] = mine;
    return { kind: "done", day: last.day, points: last.points, entryId: last.source === "pax" ? last.id : null };
  }
  const on = lineOn(line, day);
  if (on) {
    const logged = line.kind === "counter" || !mine.length ? null : `${mine.length}${most < Infinity ? ` of ${most}` : ""} logged`;
    return { kind: "open", line: on, logged };
  }
  // The first day with both the line's dates and a price.
  const priced = line.rules.map((r) => r.effectiveFrom).sort()[0] ?? line.from;
  const from = priced > line.from ? priced : line.from;
  const dates = `${monthDay(from)} to ${monthDay(line.to)}`;
  const month = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" }).format(new Date(`${from}T00:00:00Z`));
  const pick =
    from.slice(0, 7) === line.to.slice(0, 7)
      ? `Pick a ${month} day to mark it`
      : `Pick a day from ${dates} to mark it`;
  return { kind: "other-day", dates, pick };
}

/** How long after its last day a daily counter stays in the open on the log page, to fill in days. */
const CATCH_UP_DAYS = 7;

/** Whether a counter is drawn as a calendar of days. One that asks for a note each time cannot be. */
export const isDaily = (line: Pick<LogLine, "dailyLimit" | "noteRequired" | "to">, today: string) =>
  line.dailyLimit !== null && !line.noteRequired && today <= addDays(line.to, CATCH_UP_DAYS);

/** The one-tap amounts: a tenth and a quarter of the day, when those are whole numbers. */
export const quickAmounts = (limit: number) => [limit / 10, limit / 4].filter(Number.isInteger);

export type MonthDay = {
  day: string;
  amount: number;
  /** open: may be tapped. later: not here yet. closed: outside the challenge. */
  state: "open" | "later" | "closed";
  done: boolean;
  undoId: string | null;
};
export type Month = {
  name: string;
  /** Empty places before the first day, so it falls under its weekday. Weeks start on Monday. */
  blanks: number;
  days: MonthDay[];
  /** How many of its days in the challenge are done, and how many there are. */
  done: number;
  of: number;
  /** A day in the month before or after, when the challenge has days there. */
  earlier: string | null;
  later: string | null;
};

/** The month that holds `shown`, for a counter with a daily limit. */
export function dailyMonth(line: Pick<LogLine, "from" | "to" | "amounts" | "dailyLimit">, shown: string, today: string): Month {
  const first = `${shown.slice(0, 7)}-01`;
  const next = `${addDays(first, 31).slice(0, 7)}-01`;
  const at = new Map(line.amounts.map((a) => [a.day, a]));
  const days: MonthDay[] = [];
  for (let day = first; day < next; day = addDays(day, 1)) {
    const mine = at.get(day);
    const amount = mine?.amount ?? 0;
    const state = day < line.from || day > line.to ? "closed" : day > today ? "later" : "open";
    days.push({ day, amount, state, done: line.dailyLimit !== null && amount >= line.dailyLimit, undoId: mine?.undoId ?? null });
  }
  const own = days.filter((d) => d.state !== "closed");
  return {
    name: new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" }).format(new Date(`${first}T00:00:00Z`)),
    blanks: daysBetween(weekStart(first), first),
    days,
    done: own.filter((d) => d.done).length,
    of: own.length,
    earlier: line.from < first ? addDays(first, -1) : null,
    later: line.to >= next ? next : null,
  };
}

export type StripDay = { day: string; state: "posted" | "none" | "closed" };
export type StripWeek = {
  title: string; // "This week" or "Week of Jan 4"
  days: StripDay[]; // Monday to Sunday
  earlier: string | null; // the day Earlier selects
  later: string | null; // null on the newest week, so the button is not drawn
  sixPack: boolean; // a post on each of Monday to Saturday
};

/** The week that holds `selected`. `window` is the first and last day a PAX may log. */
export function stripWeek(
  selected: string,
  window: { from: string; to: string },
  today: string,
  live: Pick<LiveCredit, "day" | "isPost">[],
): StripWeek {
  const monday = weekStart(selected);
  const posted = new Set(live.filter((c) => c.isPost).map((c) => c.day));
  const days = Array.from({ length: 7 }, (_, i): StripDay => {
    const day = addDays(monday, i);
    const closed = day < window.from || day > window.to;
    return { day, state: closed ? "closed" : posted.has(day) ? "posted" : "none" };
  });
  const move = (by: number) => {
    const day = addDays(selected, by);
    return day < window.from ? window.from : day > window.to ? window.to : day;
  };
  return {
    title: monday === weekStart(today) ? "This week" : `Week of ${monthDay(monday)}`,
    days,
    earlier: monday > weekStart(window.from) ? move(-7) : null,
    later: monday < weekStart(window.to) ? move(7) : null,
    sixPack: days.slice(0, 6).every((d) => d.state === "posted"),
  };
}

/**
 * Whether a tap would be refused as used up. This repeats the cap rules in
 * `credit` so the button can say "Logged". The server decides either way.
 */
export function isUsedUp(
  line: Pick<DayLine, "id" | "capCount" | "capPeriod" | "perAo" | "seasonCap">,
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

export type MainState = "no-ao" | "ready" | "done" | "limit" | "closed";

/** What the main button is for one day and AO, and the PAX's own entry there. `on` is the line that day, or null. */
export function mainStateOf(
  on: DayLine | null,
  live: LiveCredit[],
  day: string,
  aoId: string | undefined,
): { state: MainState; mine?: LiveCredit } {
  if (!aoId) return { state: "no-ao" };
  if (!on) return { state: "closed" };
  if (!isUsedUp(on, live, day, aoId)) return { state: "ready" };
  // A weekly or season limit can be used up by posts elsewhere. That is not "Logged".
  const mine = live.find((c) => c.activityId === on.id && c.day === day && c.aoId === aoId);
  return mine ? { state: "done", mine } : { state: "limit" };
}

/** A line is used up when every place it could be logged at is used up. */
export function isLoggedOut(
  line: Pick<DayLine, "id" | "kind" | "aoKind" | "capCount" | "capPeriod" | "perAo" | "seasonCap">,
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

/** "Once this season" becomes "once this season", for the middle of a sentence. */
export const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

export function capText(r: Pick<DayLine, "capCount" | "capPeriod" | "perAo" | "seasonCap">): string {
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

/**
 * "2.5 miles", and "1 mile": the unit agrees with the number just before it.
 * The unit is kept as the organizer typed it, except that for exactly 1 a
 * trailing "s" is dropped, or "es" after ch, sh, x, z or ss ("1 inch"). A unit
 * that ends in "ss" alone, or in no "s", never changes.
 */
export function amountWithUnit(n: number, unit: string | null): string {
  const u = (unit ?? "").trim();
  if (n !== 1 || !/[^s]s$/i.test(u)) return `${amountText(n)} ${u}`.trim();
  const one = /(ch|sh|x|z|ss)es$/i.test(u) ? u.slice(0, -2) : u.slice(0, -1);
  return `${amountText(n)} ${one}`;
}

// The amount box: up to six digits and two decimals. ".5" is 0.5 and "5." is 5,
// as an iPhone decimal keypad makes them. The browser and the server read it alike.
export const AMOUNT_MESSAGE = "Enter an amount above 0, like 3 or 2.5.";
export function amountOf(text: string): number | null {
  const t = text.trim();
  if (!/^(\d{1,6}(\.\d{0,2})?|\.\d{1,2})$/.test(t)) return null;
  const n = Number(t);
  return n > 0 ? n : null;
}

type CountWords = Pick<DayLine, "kind" | "unit" | "target" | "capCount" | "capPeriod" | "perAo" | "seasonCap">;

/** How often a line pays: "Once a day", or for a counter, "Once you reach 100 miles". */
export function countText(line: CountWords): string {
  if (line.kind === "counter" && line.target !== null) return `Once you reach ${amountWithUnit(line.target, line.unit)}`;
  return capText(line);
}

/** "37 of 100 miles": the unit agrees with the target. */
export function progressText(line: Pick<DayLine, "soFar" | "target" | "unit">): string {
  return `${amountText(line.soFar)} of ${amountWithUnit(line.target ?? 0, line.unit)}`;
}

export const AWARD_REMOVED = "An organizer removed the award, so it does not pay again.";

/**
 * What a PAX reads under a counter, and in the notice after an amount, so the
 * two always agree: "110 of 100 miles. Target reached."
 */
export function counterNote(line: Pick<DayLine, "soFar" | "target" | "unit" | "awardRemoved">): string {
  const reached = line.target !== null && line.soFar >= line.target;
  return [`${progressText(line)}.`, reached ? "Target reached." : null, line.awardRemoved ? AWARD_REMOVED : null]
    .filter(Boolean)
    .join(" ");
}

/** "Jan 31", from a plain date. */
export function monthDay(day: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(
    new Date(`${day}T00:00:00Z`),
  );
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
export function scorecardDay(s: SeasonDays, today: string): string {
  return today < s.startsOn ? s.startsOn : editableWindow(s, today).to;
}

/**
 * The hint under a line. An award line that does not say who awards it gets
 * "Organizers award this one."; the 6 Pack and Gauntlet lines say it themselves.
 */
export function lineHint(line: { kind: string; hint: string }): string {
  if (line.kind !== "award" || /organizers (can still )?award/i.test(line.hint)) return line.hint;
  return `${line.hint} Organizers award this one.`.trim();
}

import { describe, expect, it } from "vitest";
import {
  aoForDay,
  goalState,
  mainLineFor,
  mainStateOf,
  outpostLineOf,
  placeLines,
  postLineOf,
  stripWeek,
  type AoChoice,
  type DayLine,
  type LiveCredit,
  type LogLine,
  type StripWeek,
  dailyMonth,
  quickAmounts,
  type DayAmount,
} from "@/app/lib/log-lines";
import { loadLogView } from "@/app/lib/log-view";
import { readSeasonFile } from "@/db/season-file";
import { getDb } from "@/db/client";
import { FORK, forkPax, loadForkSeason } from "./helpers/fork-season";

const FILE = readSeasonFile("tests/fixtures/season.json");
// January 1, 2027 is a Friday.
const SEASON = { from: "2027-01-01", to: "2027-03-31" };
const posts = (...days: string[]) => days.map((day) => ({ day, isPost: true }));
const states = (w: StripWeek) => w.days.map((d) => d.state);

describe("stripWeek", () => {
  it("closes Monday to Thursday of the first week, and has no week before it", () => {
    const w = stripWeek("2027-01-01", { ...SEASON, to: "2027-01-02" }, "2027-01-02", posts("2027-01-01"));
    expect(w.days.map((d) => d.day)).toEqual([
      "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03",
    ]);
    expect(states(w)).toEqual(["closed", "closed", "closed", "closed", "posted", "none", "closed"]);
    expect(w).toMatchObject({ title: "This week", earlier: null, later: null, sixPack: false });
  });

  it("closes the days still to come in the current week, and moves seven days back", () => {
    const w = stripWeek("2027-02-10", { ...SEASON, to: "2027-02-10" }, "2027-02-10", []);
    expect(states(w)).toEqual(["none", "none", "none", "closed", "closed", "closed", "closed"]);
    expect(w).toMatchObject({ title: "This week", earlier: "2027-02-03", later: null });
  });

  it("keeps Earlier and Later inside the window", () => {
    const window = { from: "2027-01-01", to: "2027-01-20" };
    // A week back from Monday January 4 would be before the season.
    expect(stripWeek("2027-01-04", window, "2027-01-20", [])).toMatchObject({
      title: "Week of Jan 4",
      earlier: "2027-01-01",
      later: "2027-01-11",
    });
    // A week on from Sunday January 17 is past the last day.
    expect(stripWeek("2027-01-17", window, "2027-01-20", []).later).toBe("2027-01-20");
  });

  it("closes the days after the season in its last week", () => {
    const w = stripWeek("2027-03-31", SEASON, "2027-03-31", []);
    expect(states(w).slice(2)).toEqual(["none", "closed", "closed", "closed", "closed"]);
    expect(w.later).toBeNull();
  });

  it("has no newer week than the season's last one in the grace days", () => {
    const w = stripWeek("2027-03-31", SEASON, "2027-04-06", []);
    expect(w).toMatchObject({ title: "Week of Mar 29", later: null, earlier: "2027-03-24" });
  });

  it("runs across a month end", () => {
    const w = stripWeek("2027-02-02", SEASON, "2027-03-01", posts("2027-02-01"));
    expect(w.title).toBe("Week of Feb 1");
    expect(stripWeek("2027-01-31", SEASON, "2027-03-01", []).days.map((d) => d.day)).toContain("2027-01-25");
  });

  it("is a 6 Pack with a post on each of Monday to Saturday, and not with five", () => {
    const six = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09"];
    expect(stripWeek("2027-01-04", SEASON, "2027-02-01", posts(...six)).sixPack).toBe(true);
    // A Sunday post does not make up for a missed day.
    expect(stripWeek("2027-01-04", SEASON, "2027-02-01", posts(...six.slice(1), "2027-01-10")).sixPack).toBe(false);
    // A day with something that is not a post is not a day posted.
    const claims = [...posts(...six.slice(1)), { day: six[0], isPost: false }];
    expect(stripWeek("2027-01-04", SEASON, "2027-02-01", claims)).toMatchObject({ sixPack: false });
  });
});

const spot = (id: string, more: Partial<AoChoice> = {}): AoChoice => ({ id, name: `Fake AO ${id}`, kind: "regular", meetsOn: null, ...more });
const credit = (aoId: string | null, day: string, more: Partial<LiveCredit> = {}): LiveCredit => ({
  id: `${aoId}-${day}`, activityId: "post", aoId, day, isPost: true, source: "pax", points: 1, ...more,
});

describe("aoForDay", () => {
  // Wednesday January 6. "mon" meets on Mondays only.
  const day = "2027-01-06";
  const aos = [spot("north"), spot("south"), spot("east"), spot("mon", { meetsOn: [1] }), spot("out", { kind: "outpost" })];
  const pick = (more: Partial<Parameters<typeof aoForDay>[0]>) =>
    aoForDay({ picked: undefined, day, live: [], recentAoIds: [], aos, ...more })?.id ?? null;

  it("takes what was picked for the day first", () => {
    expect(pick({ picked: "east", live: [credit("south", day)], recentAoIds: ["north"] })).toBe("east");
    expect(pick({ picked: "out" })).toBe("out");
  });
  it("then the AO of the newest post on that day", () => {
    expect(pick({ live: [credit("south", day), credit("north", day)], recentAoIds: ["east"] })).toBe("south");
    // Something at an AO that is not a post does not count.
    expect(pick({ live: [credit("south", day, { isPost: false })], recentAoIds: ["east"] })).toBe("east");
  });
  it("then the newest recent AO that meets that weekday", () => {
    expect(pick({ recentAoIds: ["mon", "south", "north"] })).toBe("south");
  });
  it("and otherwise none", () => {
    expect(pick({})).toBeNull();
    expect(pick({ recentAoIds: ["mon"] })).toBeNull();
    expect(pick({ recentAoIds: ["gone"] })).toBeNull();
  });
  it("never offers an Outpost on its own, even as the most recent AO", () => {
    expect(pick({ recentAoIds: ["out", "north"], live: [credit("out", "2027-01-05")] })).toBe("north");
    expect(pick({ live: [credit("out", day)] })).toBe("out");
  });
});

describe("mainStateOf", () => {
  const day = "2027-01-06";
  const line = (caps: Partial<DayLine>) =>
    ({ id: "post", capCount: 1, capPeriod: "day", perAo: true, seasonCap: null, ...caps }) as DayLine;
  const posted = (aoId: string, on = day): LiveCredit => ({ id: `${aoId}-${on}`, activityId: "post", aoId, day: on, isPost: true, source: "pax", points: 1 });

  it("asks for an AO first, and says when the line is not open that day", () => {
    expect(mainStateOf(line({}), [], day, undefined)).toEqual({ state: "no-ao" });
    expect(mainStateOf(null, [], day, "north")).toEqual({ state: "closed" });
  });
  it("is done only with the PAX's own entry at that AO that day", () => {
    const live = [posted("north"), posted("south", "2027-01-05")];
    expect(mainStateOf(line({}), live, day, "north")).toEqual({ state: "done", mine: live[0] });
    expect(mainStateOf(line({}), live, day, "south")).toEqual({ state: "ready" });
  });
  it.each([
    ["a week", { capPeriod: "week" as const, perAo: false }],
    ["a season", { seasonCap: 1 }],
  ])("says the limit is reached, not logged, when posts elsewhere used up %s's limit", (_, caps) => {
    expect(mainStateOf(line(caps), [posted("south", "2027-01-05")], day, "north")).toEqual({ state: "limit" });
  });
});

describe("mainLineFor", () => {
  it("finds both lines by their data on a season that names them otherwise", async () => {
    const db = getDb();
    await loadForkSeason(db);
    const me = await forkPax(db, "fork-main-line");
    const outpostLine = { id: "fork-1-far", seasonId: FORK.id, slug: "far-away", name: "Far away", section: "core" as const, kind: "claim" as const, aoKind: "outpost" as const, isPost: true, updatedBy: "test" };
    const view = await loadLogView(db, me, new Date(`${FORK.startsOn}T19:00:00Z`));
    if (view.state !== "open") throw new Error("expected open");
    const base = view.lines.find((l) => l.id === FORK.postId)!;
    const lines: LogLine[] = [{ ...base, id: "special", section: "special" }, base, { ...base, ...outpostLine }];
    expect(mainLineFor(spot("a"), lines)?.id).toBe(FORK.postId);
    expect(mainLineFor(spot("b", { kind: "black_ops" }), lines)?.id).toBe(FORK.postId);
    expect(mainLineFor(spot("o", { kind: "outpost" }), lines)?.slug).toBe("far-away");
    expect(mainLineFor(spot("o", { kind: "outpost" }), [base])).toBeUndefined();
  });
});

/** A line of the test scorecard as the loader gives it, so a line added there is placed here too. */
const logLine = (l: (typeof FILE.lines)[number]): LogLine => ({
  id: l.slug,
  slug: l.slug,
  name: l.name,
  hint: l.hint,
  section: l.section,
  kind: l.kind,
  aoKind: l.aoKind,
  noteRequired: l.noteRequired,
  isPost: l.isPost,
  from: l.startsOn ?? FILE.season.startsOn,
  to: l.endsOn ?? FILE.season.endsOn,
  unit: l.unit,
  soFar: 0,
  dailyLimit: null,
  amounts: [],
  awardRemoved: false,
  rules: l.rule ? [{ activityId: l.slug, effectiveFrom: FILE.season.startsOn, version: 1, ...l.rule }] : [],
});
// Core lines first, as the loader orders them, and only what it sends: published and priced.
const SCORECARD = FILE.lines.filter((l) => l.status === "published" && l.rule)
  .map(logLine)
  .sort((a, b) => Number(b.section === "core") - Number(a.section === "core"));

/** Every line is in exactly one place: the two the main button logs, an award, or one of the three groups. */
function nothingLost(lines: LogLine[]) {
  const { common, more, goals } = placeLines(lines);
  const elsewhere = [postLineOf(lines), outpostLineOf(lines), ...lines.filter((l) => l.kind === "award")];
  const all = [...common, ...more, ...goals, ...elsewhere.filter((l) => l !== undefined)];
  expect(all.map((l) => l.id).sort()).toEqual(lines.map((l) => l.id).sort());
}

const slugs = (lines: LogLine[]) => lines.map((l) => l.slug);

describe("placeLines", () => {
  it("places the test scorecard", () => {
    const { common, more, goals } = placeLines(SCORECARD);
    expect(slugs(common)).toEqual(["pre-party", "q", "second-f", "one-on-one"]);
    expect(slugs(more)).toEqual(["serve", "new-event", "check-in", "long-ruck", "dr", "fng"]);
    expect(slugs(goals)).toEqual(["steps", "long-read", "short-read", "study"]);
    nothingLost(SCORECARD);
  });

  it("places another season's lines by their data, and loses none", async () => {
    const db = getDb();
    await loadForkSeason(db);
    const me = await forkPax(db, "fork-placed");
    const view = await loadLogView(db, me, new Date(`${FORK.startsOn}T19:00:00Z`));
    if (view.state !== "open") throw new Error("expected open");
    const base = view.lines.find((l) => l.id === FORK.postId)!;
    const rule = base.rules[0];
    const make = (id: string, more: Partial<LogLine> = {}, capPeriod = rule.capPeriod): LogLine => ({
      ...base, id, slug: id, aoKind: null, isPost: false, rules: [{ ...rule, activityId: id, capPeriod }], ...more,
    });
    const lines = [
      base,
      make("second-post", { isPost: true, aoKind: "any_post" }),
      make("far", { isPost: true, aoKind: "outpost" }),
      make("a"), make("b"), make("yearly", {}, "season"), make("c"), make("d"), make("e"),
      make("extra", { section: "special" }),
      make("book", { section: "special" }, "season"),
      make("miles", { section: "special", kind: "counter" }),
      make("prize", { section: "special", kind: "award" }),
    ];
    const { common, more, goals } = placeLines(lines);
    expect(slugs(common)).toEqual(["a", "b", "c", "d"]);
    expect(slugs(more)).toEqual(["second-post", "e", "extra"]);
    expect(slugs(goals)).toEqual(["yearly", "book", "miles"]);
    nothingLost(lines);
  });

  it("places a line by its newest rule", () => {
    const [serve] = SCORECARD.filter((l) => l.slug === "serve");
    const later = { ...serve.rules[0], version: 2, effectiveFrom: "2027-02-01", capPeriod: "season" as const };
    expect(slugs(placeLines([{ ...serve, rules: [...serve.rules, later] }]).goals)).toEqual(["serve"]);
  });
});

describe("goalState", () => {
  // A one-tap goal, held to January.
  const goal = (more: Partial<LogLine> = {}) => ({
    ...SCORECARD.find((l) => l.slug === "long-read")!,
    from: "2027-01-01",
    to: "2027-01-31",
    ...more,
  });
  const mine = (day: string, more: Partial<LiveCredit> = {}): LiveCredit => ({
    id: `e-${day}`, activityId: "long-read", aoId: null, day, isPost: false, source: "pax", points: 10, ...more,
  });

  it("is done whichever day is picked, with the PAX's own entry to undo", () => {
    for (const picked of ["2027-01-12", "2027-01-20", "2027-02-05"])
      expect(goalState(goal(), [mine("2027-01-12")], picked)).toEqual({ kind: "done", day: "2027-01-12", points: 10, entryId: "e-2027-01-12" });
  });

  it("has nothing to undo when an organizer logged it", () => {
    expect(goalState(goal(), [mine("2027-01-12", { source: "organizer" })], "2027-01-12")).toMatchObject({ kind: "done", entryId: null });
  });

  it("is open inside its dates, at that day's price", () => {
    expect(goalState(goal(), [], "2027-01-31")).toMatchObject({ kind: "open", line: { points: 10 }, logged: null });
  });

  it("says its dates and which day to pick, before them and after them", () => {
    const after = { kind: "other-day", dates: "Jan 1 to Jan 31", pick: "Pick a January day to mark it" };
    expect(goalState(goal(), [], "2027-02-01")).toEqual(after);
    const later = goal({ from: "2027-01-15", to: "2027-02-14" });
    expect(goalState(later, [], "2027-01-14")).toEqual({
      kind: "other-day",
      dates: "Jan 15 to Feb 14",
      pick: "Pick a day from Jan 15 to Feb 14 to mark it",
    });
  });

  it("is open until a season limit above one is used up", () => {
    const twice = goal({ rules: [{ ...goal().rules[0], capCount: 2 }] });
    expect(goalState(twice, [mine("2027-01-12")], "2027-01-13")).toMatchObject({ kind: "open", logged: "1 of 2 logged" });
    expect(goalState(twice, [mine("2027-01-13"), mine("2027-01-12")], "2027-01-13")).toMatchObject({ kind: "done", day: "2027-01-13" });
  });

  it("leaves a counter open below its target, and done once it paid", () => {
    const counter = goal({ kind: "counter", unit: "miles", soFar: 11, rules: [{ ...goal().rules[0], target: 28 }] });
    expect(goalState(counter, [], "2027-01-12")).toMatchObject({ kind: "open", line: { target: 28, soFar: 11 } });
    // The evaluator writes the award, so there is nothing here to undo.
    expect(goalState({ ...counter, soFar: 28 }, [mine("2027-01-12", { source: "evaluator" })], "2027-01-12")).toEqual({
      kind: "done",
      day: "2027-01-12",
      points: 10,
      entryId: null,
    });
  });
});

describe("dailyMonth", () => {
  const line = { from: "2027-01-01", to: "2027-01-31", dailyLimit: 100, amounts: [] as DayAmount[] };

  it("puts each day under its weekday, and opens only days that have come", () => {
    // January 1, 2027 is a Friday, the fifth column.
    const month = dailyMonth(line, "2027-01-20", "2027-01-20");
    expect(month).toMatchObject({ name: "January", blanks: 4, of: 31, earlier: null, later: null });
    expect(month.days.map((d) => d.state)).toEqual([...Array<string>(20).fill("open"), ...Array<string>(11).fill("later")]);
  });

  it("calls a day done at the limit and over it, not below it", () => {
    const amounts = [99.5, 100, 500].map((amount, i) => ({ day: `2027-01-0${i + 1}`, amount, undoId: null }));
    const month = dailyMonth({ ...line, amounts }, "2027-01-01", "2027-01-05");
    expect(month.days.slice(0, 4).map((d) => d.done)).toEqual([false, true, true, false]);
    expect(month.done).toBe(2);
  });

  it("moves between months only where the challenge has days", () => {
    const long = { ...line, from: "2027-01-30", to: "2027-03-02" };
    expect(dailyMonth(long, "2027-01-31", "2027-03-02")).toMatchObject({ of: 2, earlier: null, later: "2027-02-01" });
    expect(dailyMonth(long, "2027-02-10", "2027-03-02")).toMatchObject({ of: 28, earlier: "2027-01-31", later: "2027-03-01" });
    expect(dailyMonth(long, "2027-03-01", "2027-03-02")).toMatchObject({ of: 2, earlier: "2027-02-28", later: null });
  });
});

it("quickAmounts leaves out a step that is not a whole number", () => {
  expect(quickAmounts(100)).toEqual([10, 25]);
  expect(quickAmounts(50)).toEqual([5]);
  expect(quickAmounts(1)).toEqual([]);
});

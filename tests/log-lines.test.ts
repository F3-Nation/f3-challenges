import { describe, expect, it } from "vitest";
import {
  aoForDay,
  mainLineFor,
  mainStateOf,
  stripWeek,
  type AoChoice,
  type DayLine,
  type LiveCredit,
  type LogLine,
  type StripWeek,
} from "@/app/lib/log-lines";
import { loadLogView } from "@/app/lib/log-view";
import { getDb } from "@/db/client";
import { FORK, forkPax, loadForkSeason } from "./helpers/fork-season";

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
  id: `${aoId}-${day}`, activityId: "post", aoId, day, isPost: true, source: "pax", ...more,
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
  const posted = (aoId: string, on = day): LiveCredit => ({ id: `${aoId}-${on}`, activityId: "post", aoId, day: on, isPost: true, source: "pax" });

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

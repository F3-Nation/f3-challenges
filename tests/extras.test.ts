import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { goalState, type AoChoice, type LineRule, type LiveCredit, type LogLine } from "@/app/lib/log-lines";
import type { WeightLine } from "@/app/lib/weight-checks";
import { Extras, GoalRow } from "@/app/log/extras";
import { goalDetails } from "@/app/log/log-line";

vi.mock("@/app/log/undo-button", () => ({ UndoButton: () => null }));

const rule = (more: Partial<LineRule> = {}): LineRule =>
  ({ activityId: "x", effectiveFrom: "2027-01-01", version: 1, points: 3, capCount: 1, capPeriod: "day", perAo: false, seasonCap: null, target: null, ...more });
const line = (id: string, rules: LineRule[], more: Partial<LogLine> = {}): LogLine =>
  ({
    id, slug: id, name: `Fake ${id}`, hint: "", section: "core", kind: "claim", aoKind: null, isPost: false,
    noteRequired: false, unit: null, soFar: 0, dailyLimit: null, amounts: [], awardRemoved: false, from: "2027-01-01", to: "2027-03-31", rules: rules.map((r) => ({ ...r, activityId: id })), ...more,
  });
const credit = (activityId: string, day: string, aoId: string | null = null): LiveCredit => ({
  id: `${activityId}-${day}-${aoId}`, activityId, aoId, day, isPost: false, source: "pax", points: 3,
});
const ao = (id: string): AoChoice => ({ id, name: `Fake AO ${id}`, kind: "regular", meetsOn: null });
const north = ao("north");

function words(lines: LogLine[], live: LiveCredit[], { day = "2027-01-07", place = null as AoChoice | null, weights = [] as WeightLine[] } = {}) {
  const none = () => {};
  const html = renderToStaticMarkup(
    createElement(Extras, {
      lines, live, day, place, today: "2027-01-07", from: "2027-01-01", endsOn: "2027-03-31", aos: [north, ao("south")],
      awards: null, weights, copy: { moreWays: "More", moreWaysList: "And more", goals: "Goals" }, locked: false, onDay: () => true, busy: false, saving: "",
      onSubmit: none, onPickAo: none, onOpenEntry: none, onWeigh: none, onUndone: none, ignoreUndo: () => false,
    }),
  );
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

describe("the rows under the main button", () => {
  it("are headed by the day they log to", () => {
    const lines = [line("party", [rule()])];
    expect(words(lines, [])).toContain("Also today");
    expect(words(lines, [], { day: "2027-01-05" })).toContain("Also on Tue, Jan 5");
  });

  it("say which day used up a line's week", () => {
    const weekly = [line("weekly", [rule({ capPeriod: "week" })])];
    const live = [credit("weekly", "2027-01-04")];
    expect(words(weekly, live)).toContain("Logged Mon, Jan 4");
    // The week before is open.
    expect(words(weekly, live, { day: "2027-01-02" })).not.toContain("Logged");
  });

  it("draw a daily counter in the open until a week after its last day, then fold it with the goals", () => {
    const counter = (to: string) =>
      line("burn", [rule({ capPeriod: "season", points: 10, target: 700 })], {
        kind: "counter", unit: "reps", dailyLimit: 100, soFar: 160, to,
        amounts: [{ day: "2027-01-01", amount: 100, undoId: "a" }, { day: "2027-01-07", amount: 60, undoId: "b" }],
      });
    const open = words([counter("2027-01-31")], []);
    expect(open).toContain("Today: 60 of 100 reps");
    expect(open).toContain("+10 +25 Other Finish day");
    expect(open).toContain("January: 1 of 31 days done");
    expect(open).not.toContain("Goals");
    // Over, but still open to check off. No amount can go on a day after it.
    const over = words([counter("2027-01-02")], []);
    expect(over).toContain("January: 1 of 2 days done");
    expect(over).not.toContain("Finish day");
    expect(words([{ ...counter("2026-12-30"), from: "2026-12-01" }], [])).toContain("Goals");
  });

  it("count only the picked AO where the limit is per AO", () => {
    const live = [credit("q", "2027-01-06", "south"), credit("q", "2027-01-04", "north")];
    const weekly = [line("q", [rule({ capPeriod: "week", perAo: true })], { aoKind: "any_post" })];
    expect(words(weekly, live, { place: north })).toContain("Logged Mon, Jan 4");
    const thrice = [line("q", [rule({ capCount: 3, perAo: true })], { aoKind: "any_post" })];
    const day = "2027-01-07";
    expect(words(thrice, [credit("q", day, "south"), credit("q", day, "north")], { place: north })).toContain("1 of 3 logged");
  });
});

describe("the closed Season goals line", () => {
  const season = [rule({ capPeriod: "season" })];
  const goals = [
    line("late", season, { to: "2027-02-28" }),
    line("soon", season, { to: "2027-01-31" }),
    line("done", season, { to: "2027-01-15" }),
    line("open", season),
  ];

  it("counts what is done, and names the open goal that ends first", () => {
    expect(words(goals, [credit("done", "2027-01-05")])).toContain("1 of 4 done. Fake soon ends Jan 31");
  });

  it("names no date when only goals that last all season are open", () => {
    expect(words([goals[3]], [])).toMatch(/0 of 1 done$/);
  });
});

it("a goal that counts more than once says how often, and one that counts once does not", () => {
  const says = (capCount: number) => goalDetails({ hint: "", ...rule({ capCount, capPeriod: "season" }) })[0];
  expect(says(1)).toBe("3 points");
  expect(says(3)).toBe("3 points, 3 times this season");
});

describe("a season goal that tracks weight", () => {
  const goal = [line("lose", [rule({ points: 10, capPeriod: "season" })], { kind: "claim" })];
  const weight = (more: Partial<WeightLine> = {}): WeightLine => ({
    activityId: "lose", goal: 10, start: 231.7, startDay: "2027-01-01", startOpen: true, startLastDay: "2027-01-07",
    weights: [{ day: "2027-01-06", pounds: 227.2 }], lost: 4.5, removed: false, ...more,
  });
  // The fold starts closed, so the row is drawn by itself.
  const open = (live: LiveCredit[], weights: WeightLine[]) => {
    const none = () => {};
    return renderToStaticMarkup(
      createElement(GoalRow, {
        line: goal[0], state: goalState(goal[0], live, "2027-01-07"), live, from: "2027-01-01", weight: weights[0], day: "2027-01-07",
        today: "2027-01-07", place: null, busy: false, saving: "", onSubmit: none, onPickAo: none, onOpenEntry: none, onWeigh: none,
        onUndone: none, ignoreUndo: () => false,
      }),
    ).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  };

  it("keeps Mark done beside the pounds lost, and never prints a weight", () => {
    const text = open([], [weight()]);
    expect(text).toContain("4.5 of 10 lbs lost.");
    expect(text).toContain("Track weight");
    expect(text).toContain("Mark done");
    expect(text).not.toMatch(/231|227/);
  });

  it("says only that it is done once it paid, and still opens the weights, to fix a mistake", () => {
    const text = open([{ ...credit("lose", "2027-01-06"), source: "evaluator", points: 10 }], [weight({ lost: 1 })]);
    expect(text).toContain("Done Jan 6, +10");
    expect(text).not.toContain("lbs lost");
    expect(text).toContain("Track weight");
  });

  it("says when an organizer took the points away, and shows no weights link where none are tracked", () => {
    const text = open([], [weight({ removed: true })]);
    // Mark done is still there and still pays, so only the weights are named.
    expect(text).toContain("An organizer removed these points, so your weights will not add them again.");
    expect(text).not.toContain("does not pay again");
    expect(text).toContain("Mark done");
    expect(open([], [])).not.toContain("Track weight");
  });
});

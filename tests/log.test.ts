import { describe, expect, it, vi } from "vitest";
import { logActivity, undoEntry } from "@/app/log/actions";
import { lineOn, postLineOf, type LogLine, type LineRule } from "@/app/lib/log-lines";
import { getDb } from "@/db/client";

vi.mock("@/db/client", () => ({ getDb: vi.fn() }));

const good = { activityId: "2027-post", aoId: "ao1", day: "2027-01-02", requestId: "r1", viewDay: "2027-01-02" };
const send = (change: Record<string, string>) => {
  const form = new FormData();
  Object.entries({ ...good, ...change }).forEach(([k, v]) => form.set(k, v));
  return logActivity(null, form);
};

it.each([
  ["a day that does not exist", { day: "2027-02-30" }, "Pick a date."],
  ["a day that is not a date", { day: "yesterday" }, "Pick a date."],
  ["a bad activity id", { activityId: "x'; --" }, "Pick a challenge."],
  ["a bad AO id", { aoId: "" }, "Pick an AO."],
  ["a page with no date", { viewDay: "" }, "Reload the page and try again."],
])("refuses %s before any database call", async (_name, change, reason) => {
  expect(await send(change)).toEqual({ ok: false, reason });
  expect(getDb).not.toHaveBeenCalled();
});

it("refuses a bad entry id on undo before any database call", async () => {
  const form = new FormData();
  form.set("entryId", "x'; --");
  form.set("requestId", "r2");
  form.set("viewDay", "2027-01-02");
  expect(await undoEntry(null, form)).toEqual({ ok: false, reason: "That entry is not here." });
  expect(getDb).not.toHaveBeenCalled();
});

const rule = (version: number, effectiveFrom: string, points: number, more: Partial<LineRule> = {}): LineRule => ({
  activityId: "x", effectiveFrom, version, points, capCount: 1, capPeriod: "day", perAo: false, seasonCap: null, target: null, ...more,
});
const line = (more: Partial<LogLine> = {}): LogLine => ({
  id: "x", slug: "x", name: "Fake line", hint: "", section: "special", kind: "claim", aoKind: null,
  noteRequired: false, isPost: false, from: "2038-01-01", to: "2038-03-31", unit: null, soFar: 0, dailyLimit: null, amounts: [], awardRemoved: false,
  rules: [rule(1, "2038-01-01", 2), rule(2, "2038-02-01", 5, { capPeriod: "week" })],
  ...more,
});

describe("lineOn", () => {
  it("uses the price in force on the picked day", () => {
    const l = line();
    expect(lineOn(l, "2038-01-31")).toMatchObject({ points: 2, capPeriod: "day" });
    expect(lineOn(l, "2038-02-01")).toMatchObject({ points: 5, capPeriod: "week" });
    expect(lineOn(l, "2038-03-01")).toMatchObject({ points: 5 });
  });
  it("is the first version on the first day it is open", () => {
    expect(lineOn(line(), "2038-01-01")?.points).toBe(2);
  });
  it("is null outside the line's dates", () => {
    const l = line({ from: "2038-01-10", to: "2038-01-20" });
    expect(lineOn(l, "2038-01-09")).toBeNull();
    expect(lineOn(l, "2038-01-21")).toBeNull();
    expect(lineOn(l, "2038-01-20")).not.toBeNull();
  });
  it("is null on a day before its first rule", () => {
    expect(lineOn(line({ rules: [rule(1, "2038-02-01", 3)] }), "2038-01-15")).toBeNull();
  });
  it("breaks a tie by the higher version", () => {
    const l = line({ rules: [rule(1, "2038-01-01", 2), rule(2, "2038-01-01", 4)] });
    expect(lineOn(l, "2038-01-02")?.points).toBe(4);
  });
});

describe("postLineOf", () => {
  const post = (id: string, more: Partial<LogLine> = {}) =>
    line({ id, slug: id, section: "core", isPost: true, aoKind: "any_post", ...more });
  it("takes the first core post line that takes any AO, whatever its slug", () => {
    const lines = [line({ id: "a" }), post("second-post"), post("post")];
    expect(postLineOf(lines)?.id).toBe("second-post");
    expect(postLineOf([post("beatdown")])?.slug).toBe("beatdown");
  });
  it("skips a special, an Outpost line and a line that is not a post", () => {
    const lines = [
      post("special-post", { section: "special" }),
      post("outpost", { aoKind: "outpost" }),
      line({ id: "post", slug: "post", section: "core", aoKind: "any_post" }),
    ];
    expect(postLineOf(lines)).toBeUndefined();
  });
});

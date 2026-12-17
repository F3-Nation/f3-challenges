import { expect, it, vi } from "vitest";
import { logActivity, undoEntry } from "@/app/log/actions";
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

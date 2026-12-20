import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { fillMeetingDays, meetingDays, SeriesEvent } from "@/db/ao-schedule";
import { getDb } from "@/db/client";
import { ao } from "@/db/schema";
import { aosOn, defaultAoFor, meetsOn, type AoChoice } from "@/app/lib/log-lines";
import series from "./fixtures/f3-event-series.json";

const NORTH = 950001; // Monday and Thursday: two events for one AO
const SOUTH = 950002; // Tuesday
const ELSEWHERE = 950003; // Sunday
const NO_DAY = 950004; // dayOfWeek null
const UNKNOWN_DAY = 950005; // a weekday name nobody knows
const NOT_HERE = 950099; // no AO row

const events = () => series.events.map((e) => SeriesEvent.parse(e));
const choice = (id: string, days: number[] | null): AoChoice => ({ id, name: id, kind: "regular", meetsOn: days });

describe("meetsOn", () => {
  it("follows the weekday of the picked day, with Sunday as 0", () => {
    // 2027-01-03 is a Sunday.
    const week = ["2027-01-03", "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09"];
    week.forEach((day, weekday) => {
      for (let d = 0; d < 7; d++) expect(meetsOn(choice("x", [d]), day)).toBe(d === weekday);
    });
  });

  it("reads 2027-01-01 as a Friday", () => {
    expect(meetsOn(choice("x", [5]), "2027-01-01")).toBe(true);
    expect(meetsOn(choice("x", [0, 1, 2, 3, 4, 6]), "2027-01-01")).toBe(false);
  });

  it("treats an AO with no days set yet as meeting every day", () => {
    for (const day of ["2027-01-01", "2027-01-02", "2027-01-03"]) expect(meetsOn(choice("x", null), day)).toBe(true);
  });

  it("is not moved by the time zone of the machine running it", () => {
    expect(meetsOn(choice("x", [6]), "2027-01-02")).toBe(true);
    expect(meetsOn(choice("x", [6]), "2027-03-14")).toBe(false); // a Sunday, the day clocks change
  });
});

describe("aosOn", () => {
  const aos = [choice("mwf", [1, 3, 5]), choice("tts", [2, 4, 6]), choice("any", null)];
  it("offers only the AOs that meet that day", () => {
    expect(aosOn(aos, "2027-01-01", false).map((a) => a.id)).toEqual(["mwf", "any"]); // Friday
    expect(aosOn(aos, "2027-01-02", false).map((a) => a.id)).toEqual(["tts", "any"]); // Saturday
    expect(aosOn(aos, "2027-01-03", false).map((a) => a.id)).toEqual(["any"]); // Sunday
  });
  it("offers all of them when the PAX asked", () => {
    expect(aosOn(aos, "2027-01-03", true)).toEqual(aos);
  });
});

describe("defaultAoFor", () => {
  const offered = [choice("a", null), choice("b", null)];
  it("takes the newest recent AO that is offered", () => {
    expect(defaultAoFor(["c", "b", "a"], offered)).toBe("b");
  });
  it("is null when no recent AO is offered, or there are none", () => {
    expect(defaultAoFor(["c"], offered)).toBeNull();
    expect(defaultAoFor([], offered)).toBeNull();
  });
});

describe("meetingDays", () => {
  const days = meetingDays(events());
  it("merges an AO's events into sorted weekdays", () => {
    expect(days.get(NORTH)).toEqual([1, 4]);
    expect(days.get(SOUTH)).toEqual([2]);
    expect(days.get(ELSEWHERE)).toEqual([0]);
  });
  it("skips an event with no weekday, and one with a weekday it does not know", () => {
    expect(days.has(NO_DAY)).toBe(false);
    expect(days.has(UNKNOWN_DAY)).toBe(false);
  });
  it("keeps an org id that has no AO here, for the fill to count", () => {
    expect(days.get(NOT_HERE)).toEqual([6]);
  });
  it("does not repeat a day listed twice", () => {
    const twice = { dayOfWeek: "friday", parents: [{ parentId: 1 }] };
    expect(meetingDays([twice, twice]).get(1)).toEqual([5]);
  });
});

describe("fillMeetingDays", () => {
  const db = getDb();
  const tag = randomUUID().slice(0, 8);
  const ids = { north: `sched-n-${tag}`, south: `sched-s-${tag}`, any: `sched-a-${tag}` };
  const mine = async () =>
    new Map((await db.select().from(ao).where(inArray(ao.id, Object.values(ids)))).map((r) => [r.id, r.meetsOn]));

  it("fills only AOs with no days set, and counts the rest without naming them", async () => {
    await db.insert(ao).values([
      { id: ids.north, name: `Sched North ${tag}`, f3OrgId: NORTH },
      { id: ids.south, name: `Sched South ${tag}`, f3OrgId: SOUTH, meetsOn: [3] },
    ]);
    try {
      // North is filled, South already had days, and Elsewhere and the missing AO have no row here.
      expect(await fillMeetingDays(db, meetingDays(events()))).toEqual({ filled: 1, kept: 1, notFound: 2 });
      expect((await mine()).get(ids.north)).toEqual([1, 4]);
      expect((await mine()).get(ids.south)).toEqual([3]);
      // A second run has nothing left to fill.
      expect(await fillMeetingDays(db, meetingDays(events()))).toEqual({ filled: 0, kept: 2, notFound: 2 });
    } finally {
      await db.delete(ao).where(inArray(ao.id, Object.values(ids)));
    }
  });

  it("leaves an organizer's every-day choice (all seven days) alone when the import runs again", async () => {
    const all = [0, 1, 2, 3, 4, 5, 6];
    await db.insert(ao).values({ id: ids.any, name: `Sched Any ${tag}`, f3OrgId: NORTH, meetsOn: all });
    try {
      const run = () => fillMeetingDays(db, meetingDays(events()));
      expect(await run()).toMatchObject({ kept: 1 });
      expect(await run()).toMatchObject({ kept: 1 });
      expect((await mine()).get(ids.any)).toEqual(all);
    } finally {
      await db.delete(ao).where(eq(ao.id, ids.any));
    }
  });

  it("refuses a day that is not a weekday, as the database check", async () => {
    await expect(
      db.insert(ao).values({ id: ids.any, name: `Sched Bad ${tag}`, meetsOn: [7] }),
    ).rejects.toThrow();
    await expect(db.insert(ao).values({ id: ids.any, name: `Sched Empty ${tag}`, meetsOn: [] })).rejects.toThrow();
  });
});

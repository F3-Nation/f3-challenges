import { describe, expect, it } from "vitest";
import { claimKey, periodKey } from "@/app/lib/claim-key";
import {
  addDays,
  dayHasTurned,
  editableWindow,
  isRealDate,
  localTime,
  localToday,
  msToNextMidnight,
  weekStart,
} from "@/app/lib/dates";

const season = { startsOn: "2027-01-01", endsOn: "2027-03-31", backfillDays: 7 };

describe("localToday", () => {
  it("uses the season's time zone, not UTC", () => {
    // 11:59 pm Central on 12.31 is already 1.1 in UTC.
    expect(localToday("America/Chicago", new Date("2027-01-01T05:59:00Z"))).toBe("2026-12-31");
    expect(localToday("America/Chicago", new Date("2027-01-01T06:00:00Z"))).toBe("2027-01-01");
  });
  it("follows daylight saving time", () => {
    // Central is UTC-6 in winter and UTC-5 in summer, so midnight moves an hour.
    expect(localToday("America/Chicago", new Date("2027-07-01T04:59:00Z"))).toBe("2027-06-30");
    expect(localToday("America/Chicago", new Date("2027-07-01T05:00:00Z"))).toBe("2027-07-01");
  });
});

describe("localTime", () => {
  it("shows a moment in Central time, not UTC, standard and daylight", () => {
    // ICU may put a narrow no-break space before PM, which \s matches.
    expect(localTime(new Date("2026-12-17T22:38:00Z"))).toMatch(/^Dec 17, 4:38\sPM CST$/);
    expect(localTime(new Date("2027-03-15T04:05:00Z"))).toMatch(/^Mar 14, 11:05\sPM CDT$/);
  });
});

describe("addDays", () => {
  it("crosses month and year ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
  });
  it("knows leap years", () => {
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
  });
});

describe("isRealDate", () => {
  it.each(["2027-01-01", "2028-02-29", "2027-12-31"])("accepts %s", (day) => {
    expect(isRealDate(day)).toBe(true);
  });
  it.each(["2027-02-30", "2027-02-29", "2027-13-01", "2027-1-1", "yesterday", "", "2027-01-01T00:00:00Z"])(
    "refuses %j",
    (day) => {
      expect(isRealDate(day)).toBe(false);
    },
  );
});

describe("weekStart", () => {
  it("is the Monday of the week", () => {
    expect(weekStart("2027-01-04")).toBe("2027-01-04"); // a Monday
    expect(weekStart("2027-01-09")).toBe("2027-01-04"); // the Saturday
    expect(weekStart("2027-01-10")).toBe("2027-01-04"); // the Sunday belongs to the week before
    expect(weekStart("2027-01-01")).toBe("2026-12-28"); // a Friday
  });
  it("matches the plan's first and last full weeks", () => {
    expect(weekStart("2027-01-09")).toBe("2027-01-04");
    expect(weekStart("2027-03-27")).toBe("2027-03-22");
  });
});

describe("editableWindow", () => {
  it("is seven dates including today", () => {
    expect(editableWindow(season, "2027-01-20")).toEqual({ from: "2027-01-14", to: "2027-01-20" });
  });
  it("starts no earlier than the season", () => {
    expect(editableWindow(season, "2027-01-03")).toEqual({ from: "2027-01-01", to: "2027-01-03" });
  });
  it("ends no later than the season", () => {
    expect(editableWindow(season, "2027-04-02")).toEqual({ from: "2027-03-27", to: "2027-03-31" });
  });
  it("is only today when the backfill is one day", () => {
    expect(editableWindow({ ...season, backfillDays: 1 }, "2027-01-20")).toEqual({
      from: "2027-01-20",
      to: "2027-01-20",
    });
  });
  it("is empty before the season opens", () => {
    const w = editableWindow(season, "2026-12-31");
    expect(w.from > w.to).toBe(true);
  });
});

describe("claim keys", () => {
  it("name the period a credit uses up", () => {
    expect(periodKey("day", "2027-01-05")).toBe("2027-01-05");
    expect(periodKey("week", "2027-01-09")).toBe("w2027-01-04");
    expect(periodKey("month", "2027-02-17")).toBe("2027-02");
    expect(periodKey("season", "2027-02-17")).toBe("season");
  });
  it("differ by PAX, AO, day and slot", () => {
    const base = { paxId: "p", activityId: "a", aoId: "ao1", period: "day" as const, day: "2027-01-05", slot: 0 };
    const keys = new Set([
      claimKey(base),
      claimKey({ ...base, paxId: "q" }),
      claimKey({ ...base, aoId: "ao2" }),
      claimKey({ ...base, day: "2027-01-06" }),
      claimKey({ ...base, slot: 1 }),
    ]);
    expect(keys.size).toBe(5);
  });
  it("ignore the AO when the rule is not per AO", () => {
    expect(claimKey({ paxId: "p", activityId: "a", aoId: null, period: "day", day: "2027-01-05", slot: 0 })).toBe(
      "p|a|-|2027-01-05|0",
    );
  });
});

describe("dayHasTurned", () => {
  const rendered = "2027-01-05";
  it("stays false until Central midnight, even after UTC midnight", () => {
    // 11:59 pm Central on 1.5 is 5:59 am on 1.6 in UTC.
    expect(dayHasTurned(rendered, "America/Chicago", new Date("2027-01-06T05:59:00Z"))).toBe(false);
  });
  it("turns true at Central midnight", () => {
    expect(dayHasTurned(rendered, "America/Chicago", new Date("2027-01-06T06:00:00Z"))).toBe(true);
  });
  it("is true days later too", () => {
    expect(dayHasTurned(rendered, "America/Chicago", new Date("2027-01-09T18:00:00Z"))).toBe(true);
  });
});

describe("msToNextMidnight", () => {
  const H = 60 * 60 * 1000;
  it("counts to midnight in the season's zone", () => {
    // 11:59:50 pm Central is 05:59:50 UTC in winter.
    expect(msToNextMidnight("America/Chicago", new Date("2027-01-06T05:59:50Z"))).toBe(10_000);
    expect(msToNextMidnight("America/Chicago", new Date("2027-01-06T06:00:00Z"))).toBe(24 * H);
  });
  it("is 22 or 23.5 hours on the days the clocks change", () => {
    // 1 am on 3.14.27 springs forward at 2 am, so the next midnight is 22 hours off.
    expect(msToNextMidnight("America/Chicago", new Date("2027-03-14T07:00:00Z"))).toBe(22 * H);
    // 1:30 am daylight time on 11.7.27 falls back at 2 am, so it is 23.5 hours off.
    expect(msToNextMidnight("America/Chicago", new Date("2027-11-07T06:30:00Z"))).toBe(23.5 * H);
  });
});

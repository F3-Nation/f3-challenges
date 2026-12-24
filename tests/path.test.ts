import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { credit } from "@/app/lib/ledger";
import {
  crossedTier,
  goalTier,
  paceLine,
  paceOf,
  plateLine,
  wingFill,
} from "@/app/lib/path";
import { loadPathView } from "@/app/lib/path-view";
import { googleReminderUrl, reminderCalendar, reminderOpen } from "@/app/lib/reminder";
import { currentSeason } from "@/app/lib/season";
import { getDb } from "@/db/client";
import { FORK, forkPax, loadForkSeason } from "./helpers/fork-season";

// next/headers only works inside a request. This stands in for the cookie jar.
const jar = new Map<string, { value: string; options: Record<string, unknown> }>();
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)!.value } : undefined),
      set: (name: string, value: string, options: Record<string, unknown>) => void jar.set(name, { value, options }),
    }),
}));
vi.mock("next/cache", () => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));
// The real client, with calls counted so a refusal can prove it never reached the database.
vi.mock("@/db/client", async (original) => {
  const actual = await original<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn(actual.getDb) };
});

const { revalidatePath } = await import("next/cache");
const { setGoalAction } = await import("@/app/me/actions");
const { GET } = await import("@/app/reminder.ics/route");

const db = getDb();

// A season for the route and the action to find, apart from whatever other files load.
beforeAll(async () => {
  await loadForkSeason(db);
});

// Invented tier names, listed out of order: nothing may depend on either.
const LADDER = [
  { name: "Tin", points: 75 },
  { name: "Clay", points: 50 },
  { name: "Brass", points: 100 },
];

describe("wingFill", () => {
  it.each([
    [-5, [0, 0, 0]],
    [0, [0, 0, 0]],
    [25, [0.5, 0, 0]],
    [49, [0.98, 0, 0]],
    [50, [1, 0, 0]],
    [62, [1, 0.48, 0]],
    [75, [1, 1, 0]],
    [100, [1, 1, 1]],
    [130, [1, 1, 1]],
  ])("fills the bars from the bottom at %i points", (total, bars) => {
    expect(wingFill(total, LADDER)).toEqual(bars);
  });
  it("leaves a bar with no tier empty", () => {
    expect(wingFill(130, LADDER.slice(0, 2))).toEqual([1, 1, 0]);
    expect(wingFill(130, [])).toEqual([0, 0, 0]);
  });
});

describe("plateLine", () => {
  it.each([
    [0, 0, "Your first post starts it"],
    [0, 2, "2 posts in. Clay is at 50"],
    [1, 1, "1 post in. Clay is at 50"],
    [9, 4, "4 posts in. Clay is at 50"],
    [10, 4, "40 to Clay"],
    [50, 20, "Clay. 25 to Tin"],
    [99, 40, "Tin. 1 to Brass"],
    [100, 40, "Brass, the top tier"],
  ])("at %i points with %i posts", (total, posts, line) => {
    expect(plateLine(total, LADDER, posts)).toBe(line);
  });
  it("names only the total when the season has no tiers", () => {
    expect(plateLine(12, [], 3)).toBe("Season total");
  });
});

describe("goalTier", () => {
  const tiers = [...FORK.tiers];
  const iron = tiers[0];
  const steel = tiers[1];
  it("takes the tier the cookie names", () => {
    expect(goalTier(`${FORK.id}:Steel`, FORK.id, tiers, 0)).toEqual(steel);
    expect(goalTier(`${FORK.id}:Iron`, FORK.id, tiers, 50)).toEqual(iron);
  });
  it("reads a cookie that was percent-encoded once or twice", () => {
    const once = encodeURIComponent(`${FORK.id}:Steel`);
    expect(goalTier(once, FORK.id, tiers, 0)).toEqual(steel);
    expect(goalTier(encodeURIComponent(once), FORK.id, tiers, 0)).toEqual(steel);
  });
  it("ignores another season's cookie and falls back to the next tier above the total", () => {
    expect(goalTier("other-season:Steel", FORK.id, tiers, 0)).toEqual(iron);
    expect(goalTier("other-season:Steel", FORK.id, tiers, 45)).toEqual(steel);
  });
  it("ignores a tier name this season does not have, and a broken cookie", () => {
    expect(goalTier(`${FORK.id}:Gold`, FORK.id, tiers, 0)).toEqual(iron);
    expect(goalTier("%E0%A4%A", FORK.id, tiers, 0)).toEqual(iron);
    expect(goalTier(undefined, FORK.id, tiers, 0)).toEqual(iron);
  });
  it("is the top tier once every tier is reached, and null with no tiers", () => {
    expect(goalTier(undefined, FORK.id, tiers, 80)).toEqual(steel);
    expect(goalTier(undefined, FORK.id, [], 5)).toBeNull();
    expect(goalTier(`${FORK.id}:Iron`, FORK.id, [], 5)).toBeNull();
  });
  it("sorts the tiers itself", () => {
    expect(goalTier(undefined, FORK.id, [steel, iron], 0)).toEqual(iron);
  });
});

describe("paceOf", () => {
  const base = { goal: FORK.tiers[0], startsOn: FORK.startsOn, endsOn: FORK.endsOn, lastDay: FORK.lastLoggable };
  const pace = (today: string, total = 0) => paceOf({ ...base, total, today });
  it("is before when the season has not started", () => {
    expect(pace("2039-02-02")).toEqual({ kind: "before" });
  });
  it("on day 1 asks for the goal spread over 91 days", () => {
    // 40 points over 13 weeks: 40 / (91 / 7) = 3.08, so 4.
    expect(pace(FORK.startsOn)).toEqual({ kind: "weekly", gap: 40, perWeek: 4 });
  });
  it("mid-season uses the gap and the days left", () => {
    // 30 left, 46 days left: 30 / (46 / 7) = 4.57, so 5.
    expect(pace("2039-03-20", 10)).toEqual({ kind: "weekly", gap: 30, perWeek: 5 });
  });
  it("in the last 7 days names the gap and the last day", () => {
    expect(pace("2039-04-27", 25)).toEqual({ kind: "weekly", gap: 15, perWeek: 14 });
    expect(pace("2039-04-28", 25)).toEqual({ kind: "final-week", gap: 15, by: FORK.endsOn });
    expect(pace(FORK.endsOn, 39)).toEqual({ kind: "final-week", gap: 1, by: FORK.endsOn });
  });
  it("in the grace days names the gap and the last day to log", () => {
    expect(pace("2039-05-05", 30)).toEqual({ kind: "grace", gap: 10, lastDay: FORK.lastLoggable });
    expect(pace(FORK.lastLoggable, 30)).toEqual({ kind: "grace", gap: 10, lastDay: FORK.lastLoggable });
  });
  it("is reached at or above the goal, whatever the date", () => {
    expect(pace("2039-03-20", 40)).toEqual({ kind: "reached" });
    expect(pace("2039-05-07", 90)).toEqual({ kind: "reached" });
  });
  it("never rounds a small gap down to nothing", () => {
    expect(pace(FORK.startsOn, 39)).toEqual({ kind: "weekly", gap: 1, perWeek: 1 });
  });
});

describe("paceLine", () => {
  it("says the pace when the number in it is 10 or less", () => {
    expect(paceLine({ kind: "weekly", gap: 90, perWeek: 10 }, "Tin")).toBe("About 10 points a week from here gets you to Tin.");
    expect(paceLine({ kind: "weekly", gap: 1, perWeek: 1 }, "Tin")).toBe("About 1 point a week from here gets you to Tin.");
    expect(paceLine({ kind: "final-week", gap: 10, by: "2039-05-04" }, "Tin")).toBe("10 more by May 4 gets you to Tin.");
    expect(paceLine({ kind: "grace", gap: 3, lastDay: "2039-05-10" }, "Tin")).toBe("3 more logged by May 10 gets you to Tin.");
  });
  it("says nothing above 10", () => {
    expect(paceLine({ kind: "weekly", gap: 90, perWeek: 11 }, "Tin")).toBeNull();
    expect(paceLine({ kind: "final-week", gap: 11, by: "2039-05-04" }, "Tin")).toBeNull();
    expect(paceLine({ kind: "grace", gap: 11, lastDay: "2039-05-10" }, "Tin")).toBeNull();
  });
  it("has words with no number before the season and once reached", () => {
    expect(paceLine({ kind: "before" }, "Tin")).toBe("The pace shows once the challenge opens.");
    expect(paceLine({ kind: "reached" }, "Tin")).toBe("Tin reached.");
  });
});

describe("crossedTier", () => {
  // Tier names and lines come from the fork season, never from code.
  const [iron, steel] = FORK.tiers;
  const tiers = [steel, iron]; // out of order on purpose

  it("is null when no tier line is crossed", () => {
    expect(crossedTier(0, iron.points - 1, [...tiers])).toBeNull();
    expect(crossedTier(iron.points + 1, steel.points - 1, [...tiers])).toBeNull();
    expect(crossedTier(0, 0, [])).toBeNull();
    expect(crossedTier(0, 100, [])).toBeNull();
  });
  it("names the tier crossed", () => {
    expect(crossedTier(iron.points - 1, iron.points + 1, [...tiers])).toBe(iron.name);
    expect(crossedTier(iron.points, steel.points, [...tiers])).toBe(steel.name);
  });
  it("names the highest when one log crosses two", () => {
    expect(crossedTier(0, steel.points + 5, [...tiers])).toBe(steel.name);
  });
  it("never names a tier on the way down, or when nothing moved", () => {
    expect(crossedTier(steel.points + 1, iron.points - 1, [...tiers])).toBeNull();
    expect(crossedTier(iron.points, iron.points - 1, [...tiers])).toBeNull();
    expect(crossedTier(iron.points, iron.points, [...tiers])).toBeNull();
  });
  it("counts landing exactly on the line, and not starting on it", () => {
    expect(crossedTier(iron.points - 1, iron.points, [...tiers])).toBe(iron.name);
    expect(crossedTier(iron.points, iron.points + 1, [...tiers])).toBeNull();
  });
});

describe("reminderCalendar", () => {
  const origin = "https://example.test";
  const NOW = new Date("2039-02-10T06:30:00Z"); // 11:30 pm 2.9 in Denver
  const body = reminderCalendar({ ...FORK, name: "Fork test season" }, origin, NOW);

  it("uses CRLF line ends and is one calendar with one event", () => {
    expect(body.endsWith("\r\n")).toBe(true);
    expect(body.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
    expect(body.split("\r\n")[0]).toBe("BEGIN:VCALENDAR");
    expect(body.match(/BEGIN:VEVENT/g)).toHaveLength(1);
  });
  it("starts at 8 pm floating, on the season's own date, with no zone", () => {
    expect(body).toContain("\r\nDTSTART:20390209T200000\r\n");
    expect(body).not.toMatch(/DTSTART[^\r]*(Z|TZID)/);
  });
  it("starts on the first day before the season opens", () => {
    const early = reminderCalendar({ ...FORK, name: "x" }, origin, new Date("2039-01-10T12:00:00Z"));
    expect(early).toContain("DTSTART:20390203T200000");
  });
  it("is offered through the season's last day and not in the grace days after it", () => {
    expect(reminderOpen(FORK, new Date("2039-05-05T05:00:00Z"))).toBe(true); // 11 pm 5.4 in Denver
    expect(reminderOpen(FORK, new Date("2039-05-05T07:00:00Z"))).toBe(false); // 1 am 5.5
  });
  it("repeats daily until the last day, floating too", () => {
    expect(body).toContain("\r\nRRULE:FREQ=DAILY;UNTIL=20390504T235959\r\n");
  });
  it("links to /log on the origin and to nothing personal", () => {
    expect(body).toContain(`\r\nURL:${origin}/log\r\n`);
    expect(body).not.toContain("/p/");
    expect(body).not.toMatch(/token|cookie|ic_pax/i);
    expect(body).toContain(`UID:reminder-${FORK.id}@example.test`);
  });
  it("escapes commas and semicolons in the season name", () => {
    const named = reminderCalendar({ ...FORK, name: "Fake, Iron; Test" }, origin, NOW);
    expect(named).toContain("SUMMARY:Log today for Fake\\, Iron\\; Test");
  });
});

describe("googleReminderUrl", () => {
  const params = (now: string, season = { ...FORK, name: "Fake, Iron & Test" }) => {
    const url = new URL(googleReminderUrl(season, "https://example.test", new Date(now)));
    expect(url.origin + url.pathname).toBe("https://calendar.google.com/calendar/render");
    return Object.fromEntries(url.searchParams);
  };

  it("fills in Google's form at 8 pm in the season's zone, with nothing personal", () => {
    expect(params("2039-02-10T06:30:00Z")).toEqual({
      action: "TEMPLATE",
      text: "Log today for Fake, Iron & Test",
      dates: "20390209T200000/20390209T200500",
      ctz: "America/Denver",
      details: "Open https://example.test/log to log today.",
      recur: "RRULE:FREQ=DAILY;COUNT=85", // 2.9 through 5.4, both counted
    });
  });
  it("starts on the first day before the season opens, and repeats once on the last day", () => {
    expect(params("2039-01-10T12:00:00Z")).toMatchObject({ dates: "20390203T200000/20390203T200500", recur: "RRULE:FREQ=DAILY;COUNT=91" });
    expect(params("2039-05-05T05:00:00Z")).toMatchObject({ dates: "20390504T200000/20390504T200500", recur: "RRULE:FREQ=DAILY;COUNT=1" });
  });
});

describe("GET /reminder.ics", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("links to the public site, not the address the server listens on", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://example.test/");
    const res = await GET(new Request("https://0.0.0.0:8080/reminder.ics"));
    const text = await res.text();
    expect(text).toContain("URL:https://example.test/log\r\n");
    expect(text).not.toContain("0.0.0.0");
  });

  it("is a public calendar download for the open season, with the asking origin when no site is set", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "");
    const res = await GET(new Request("http://localhost:3217/reminder.ics"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="reminder.ics"');
    const text = await res.text();
    expect(text).toContain("URL:http://localhost:3217/log\r\n");
    expect(text).not.toContain("/p/");
  });
});

describe("setGoalAction", () => {
  const form = (tier?: string) => {
    const f = new FormData();
    if (tier !== undefined) f.set("tier", tier);
    return f;
  };
  it("refuses a missing, empty or long tier before any database call", async () => {
    const { getDb: spy } = await import("@/db/client");
    vi.mocked(spy).mockClear();
    jar.clear();
    for (const tier of [undefined, "", "x".repeat(61)]) {
      expect(await setGoalAction(form(tier))).toEqual({ ok: false, reason: "Pick a tier." });
    }
    expect(spy).not.toHaveBeenCalled();
    expect(jar.size).toBe(0);
  });

  it("refuses a tier the season does not have, and writes no cookie", async () => {
    jar.clear();
    expect(await setGoalAction(form("Not a tier"))).toEqual({ ok: false, reason: "Pick a tier." });
    expect(jar.size).toBe(0);
  });

  it("sets the season's goal cookie for one of its tiers", async () => {
    jar.clear();
    // Inside the fork season, so the current season is one with tiers whatever other files loaded.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2039-03-10T18:00:00Z") });
    onTestFinished(() => void vi.useRealTimers());
    const s = await currentSeason(db);
    if (!s) throw new Error("expected a current season");
    expect(s.tiers.length).toBeGreaterThan(0);
    const tier = s.tiers.at(-1)!.name;
    expect(await setGoalAction(form(tier))).toEqual({ ok: true });
    const cookie = jar.get("ic_goal");
    expect(decodeURIComponent(cookie!.value)).toBe(`${s.id}:${tier}`);
    expect(cookie!.options).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/", maxAge: 180 * 24 * 60 * 60 });
    expect(revalidatePath).toHaveBeenCalledWith("/me");
    // And the loader's reader takes it back to the same tier.
    expect(goalTier(cookie!.value, s.id, s.tiers, 0)?.name).toBe(tier);
  });
});

describe("loadPathView on the fork season", () => {
  // 11:30 pm on 2039-03-10 in Denver, already 3.11 in Chicago and UTC.
  const NOW = new Date("2039-03-11T06:30:00Z");
  const tap = (paxId: string, day: string) =>
    credit(db, { paxId, activityId: FORK.postId, aoId: FORK.aoId, day, source: "pax", actor: `pax:${paxId}`, requestId: randomUUID() }, NOW);

  it("gives a goal from data and the required pace", async () => {
    const me = await forkPax(db, `fork-${randomUUID().slice(0, 8)}`);
    for (const day of ["2039-03-09", "2039-03-07"]) expect(await tap(me, day)).toMatchObject({ ok: true });

    const path = await loadPathView(db, me, undefined, NOW);
    expect(path).toMatchObject({
      seasonId: FORK.id,
      phase: "open",
      lastDay: FORK.lastLoggable,
      total: 2,
      goal: { name: "Iron", points: 40 },
      pace: { kind: "weekly", gap: 38, perWeek: 5 },
    });
  });

  it("follows the cookie's tier, and falls back when it is another season's", async () => {
    const me = await forkPax(db, `fork-${randomUUID().slice(0, 8)}`);
    expect((await loadPathView(db, me, `${FORK.id}:Steel`, NOW))?.goal?.name).toBe("Steel");
    expect((await loadPathView(db, me, "someone-else:Steel", NOW))?.goal?.name).toBe("Iron");
  });

  it("is in the closing phase in the grace days", async () => {
    const me = await forkPax(db, `fork-${randomUUID().slice(0, 8)}`);
    const closing = new Date("2039-05-06T18:00:00Z");
    const path = await loadPathView(db, me, undefined, closing);
    expect(path).toMatchObject({ phase: "closing", pace: { kind: "grace", lastDay: FORK.lastLoggable } });
  });

  it("is null once logging has closed", async () => {
    const me = await forkPax(db, `fork-${randomUUID().slice(0, 8)}`);
    const path = await loadPathView(db, me, undefined, new Date("2039-05-12T18:00:00Z"));
    // No season is current after its last loggable day, so the fork season has no path.
    expect(path?.seasonId).not.toBe(FORK.id);
  });
});

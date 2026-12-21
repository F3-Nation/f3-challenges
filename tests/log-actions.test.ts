import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { lastLoggableDay } from "@/app/lib/dates";
import { credit, LOGGING_CLOSED } from "@/app/lib/ledger";
import { dayChoices, dayGroups, isUsedUp, capText, lineNewest, lineOn, longDay, postLineOf } from "@/app/lib/log-lines";
import { currentSeason, latestStartedSeason, seasonForPax } from "@/app/lib/season";
import { FORK, forkPax, loadForkSeason } from "./helpers/fork-season";
import { loadHistory, loadLogView } from "@/app/lib/log-view";
import { getDb } from "@/db/client";
import { activity, activityRule, ao, ledgerEntry, pax, season } from "@/db/schema";

// next/headers only works inside a request. This stands in for the cookie jar.
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
      set: (name: string, value: string) => void jar.set(name, value),
    }),
}));
vi.mock("next/cache", () => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));
const { refresh } = await import("next/cache");

const { logActivity, undoEntry } = await import("@/app/log/actions");
const { reissueLink, signInPhone } = await import("@/app/lib/pax-session");

const db = getDb();
// Starts first, so it is the current season even though other test files add seasons.
const SEASON = "A";
const ACT = "A-post";
const AO1 = "act-ao-1";
const AO2 = "act-ao-2";
const NOW = new Date("2027-01-20T18:00:00Z");
const TODAY = "2027-01-20";

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  Object.entries(fields).forEach(([k, v]) => f.set(k, v));
  return f;
};
const tap = (fields: Record<string, string>) =>
  logActivity(null, form({ activityId: ACT, aoId: AO1, day: TODAY, requestId: randomUUID(), viewDay: TODAY, ...fields }));
const undo = (entryId: string, fields: Record<string, string> = {}) =>
  undoEntry(null, form({ entryId, requestId: randomUUID(), viewDay: TODAY, ...fields }));

async function signedIn(name: string) {
  const id = `act-${randomUUID().slice(0, 8)}`;
  await db.insert(pax).values({ id, name });
  await reissueLink(db, id, "test");
  await signInPhone(db, id);
  return id;
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await db.insert(season).values({
    id: SEASON, name: "Action test", startsOn: "2026-12-01", endsOn: "2027-03-31",
    tiers: [{ name: "Bronze", points: 50 }],
  });
  await db.insert(ao).values([{ id: AO1, name: AO1 }, { id: AO2, name: AO2 }]);
  await db.insert(activity).values({
    id: ACT, seasonId: SEASON, slug: "post", name: "Post at an AO", section: "core", kind: "claim",
    aoKind: "any_post", isPost: true, updatedBy: "test",
  });
  await db.insert(activityRule).values({
    id: `${ACT}-v1`, activityId: ACT, version: 1, points: 1, capPeriod: "day", perAo: true,
    effectiveFrom: "2027-01-01", createdBy: "test",
  });
  await db.update(activity).set({ status: "published" }).where(eq(activity.id, ACT));
});

describe("logActivity and undoEntry", () => {
  it("asks for the personal link when there is no cookie", async () => {
    jar.clear();
    expect(await tap({})).toEqual({ ok: false, reason: "Open your personal link first." });
  });

  it("logs for the PAX in the cookie and ignores a paxId in the form", async () => {
    const me = await signedIn("Fake Me");
    const other = await signedIn("Fake Other");
    await signInPhone(db, me);
    const r = await tap({ paxId: other });
    expect(r).toMatchObject({ ok: true, total: 1, points: 1 });
    const mine = await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, me));
    const theirs = await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, other));
    expect([mine.length, theirs.length]).toEqual([1, 0]);
  });

  it("counts a retry with the same request id once", async () => {
    await signedIn("Fake Retry");
    const requestId = randomUUID();
    const first = await tap({ requestId, aoId: AO2 });
    const again = await tap({ requestId, aoId: AO2 });
    expect(first).toMatchObject({ ok: true, repeated: false, total: 1 });
    expect(again).toMatchObject({ ok: true, repeated: true, total: 1 });
  });

  it("logs, undoes and logs again, then refuses undoing someone else's entry", async () => {
    const me = await signedIn("Fake Undo");
    const first = await tap({});
    if (!first.ok) throw new Error(first.reason);
    expect(await tap({})).toEqual({ ok: false, reason: "Already logged." });

    const undone = await undo(first.entryId);
    expect(undone).toEqual({ ok: true, total: 0 });
    expect(await tap({})).toMatchObject({ ok: true, total: 1 });

    await signedIn("Fake Stranger");
    const refused = await undo(first.entryId);
    expect(refused).toEqual({ ok: false, reason: "That entry is not here." });
    await signInPhone(db, me);
  });

  it("refuses a log from a page drawn yesterday and writes no row", async () => {
    const me = await signedIn("Fake Stale");
    vi.mocked(refresh).mockClear();
    expect(await tap({ day: "2027-01-19", viewDay: "2027-01-19" })).toEqual({ ok: false, reason: "new-day" });
    expect(await tap({ viewDay: "2027-01-19" })).toEqual({ ok: false, reason: "new-day" });
    expect(await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, me))).toEqual([]);
    // The refusal sends today's view back with it.
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("logs yesterday from a page drawn today", async () => {
    const me = await signedIn("Fake Yesterday");
    expect(await tap({ day: "2027-01-19" })).toMatchObject({ ok: true, day: "2027-01-19", total: 1 });
    const rows = await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, me));
    expect(rows.map((r) => r.activityDate)).toEqual(["2027-01-19"]);
  });

  it("refuses an undo from a page drawn yesterday and leaves the entry", async () => {
    await signedIn("Fake Stale Undo");
    const logged = await tap({});
    if (!logged.ok) throw new Error(logged.reason);
    expect(await undo(logged.entryId, { viewDay: "2027-01-19" })).toEqual({ ok: false, reason: "new-day" });
    expect(await tap({})).toEqual({ ok: false, reason: "Already logged." });
  });

  it("logs a day from early in the season, and refuses a day after logging has closed", async () => {
    const me = await signedIn("Fake Late");
    expect(await tap({ day: "2027-01-02" })).toMatchObject({ ok: true, day: "2027-01-02" });
    // 4.7 is the day after the last day to log. A page drawn then names that day.
    vi.setSystemTime(new Date("2027-04-07T18:00:00Z"));
    try {
      expect(await tap({ day: "2027-03-30", viewDay: "2027-04-07" })).toEqual({ ok: false, reason: LOGGING_CLOSED });
    } finally {
      vi.setSystemTime(NOW);
    }
    const rows = await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, me));
    expect(rows.map((r) => r.activityDate)).toEqual(["2027-01-02"]);
  });
});

describe("a log that crosses a tier", () => {
  /** The season's own first tier, so no name is written in this test. */
  async function firstTier() {
    const [row] = await db.select({ tiers: season.tiers }).from(season).where(eq(season.id, SEASON));
    return [...row.tiers].sort((a, b) => a.points - b.points)[0];
  }
  /** Gives the PAX a total, as an organizer correction does. */
  async function startAt(paxId: string, points: number) {
    await db.insert(ledgerEntry).values({
      id: `adj-${randomUUID().slice(0, 8)}`, seasonId: SEASON, paxId, kind: "adjust", source: "organizer",
      activityDate: "2027-01-05", points, note: "Fake starting total", actor: "org:test", requestId: randomUUID(),
    });
  }

  it("names the tier on the log that crosses it, once", async () => {
    const tier = await firstTier();
    const me = await signedIn("Fake Crosser");
    await startAt(me, tier.points - 2);
    const below = await tap({ day: "2027-01-10" });
    expect(below).toMatchObject({ ok: true, total: tier.points - 1 });
    expect(below.ok && below.crossed).toBeUndefined();
    const over = await tap({ day: "2027-01-11" });
    expect(over).toMatchObject({ ok: true, total: tier.points, crossed: tier.name });
    // Already past it: the next log crosses nothing.
    const after = await tap({ day: "2027-01-12" });
    expect(after).toMatchObject({ ok: true, total: tier.points + 1 });
    expect(after.ok && after.crossed).toBeUndefined();
  });

  it("says nothing on a repeat of the log that crossed, or on an undo", async () => {
    const tier = await firstTier();
    const me = await signedIn("Fake Repeat");
    await startAt(me, tier.points - 1);
    const requestId = randomUUID();
    const first = await tap({ requestId });
    expect(first).toMatchObject({ ok: true, repeated: false, crossed: tier.name });
    const again = await tap({ requestId });
    expect(again).toMatchObject({ ok: true, repeated: true, total: tier.points });
    expect(again.ok && again.crossed).toBeUndefined();
    if (!first.ok) throw new Error(first.reason);
    const undone = await undo(first.entryId);
    expect(undone).toEqual({ ok: true, total: tier.points - 1 });
    expect("crossed" in undone).toBe(false);
    // Logging it again crosses again: the total went back below the line.
    expect(await tap({})).toMatchObject({ ok: true, crossed: tier.name });
    await signInPhone(db, me);
  });
});

describe("log view and history", () => {
  it("lists recent AOs newest first, without repeats or Outposts, and carries each AO's days", async () => {
    const me = await signedIn("Fake Recent");
    const OUTPOST = "act-outpost";
    const OUT_AO = "act-ao-outpost";
    await db.insert(ao).values({ id: OUT_AO, name: OUT_AO, kind: "outpost" });
    await db.insert(activity).values({
      id: OUTPOST, seasonId: SEASON, slug: "outpost", name: "Post at an Outpost", section: "core", kind: "claim",
      aoKind: "outpost", updatedBy: "test",
    });
    await db.insert(activityRule).values({
      id: `${OUTPOST}-v1`, activityId: OUTPOST, version: 1, points: 1, capPeriod: "day", perAo: true,
      effectiveFrom: "2027-01-01", createdBy: "test",
    });
    await db.update(activity).set({ status: "published" }).where(eq(activity.id, OUTPOST));
    await db.update(ao).set({ meetsOn: [1, 3, 5] }).where(eq(ao.id, AO2));
    try {
      for (const [aoId, day] of [[AO1, "2027-01-11"], [AO2, "2027-01-13"], [AO1, "2027-01-12"], [AO2, "2027-01-15"]])
        expect(await tap({ aoId, day })).toMatchObject({ ok: true });
      // The newest day of all is at an Outpost, which is never a default.
      expect(await tap({ activityId: OUTPOST, aoId: OUT_AO, day: "2027-01-18" })).toMatchObject({ ok: true });

      const view = await loadLogView(db, me, NOW);
      if (view.state !== "open") throw new Error("expected open");
      expect(view.recentAoIds).toEqual([AO2, AO1]);
      const days = new Map(view.aos.map((a) => [a.id, a.meetsOn]));
      expect(days.get(AO2)).toEqual([1, 3, 5]);
      expect(days.get(AO1)).toBeNull();
    } finally {
      await db.update(ao).set({ meetsOn: null }).where(eq(ao.id, AO2));
    }
  });

  it("shows the default AO, the window and the voided row struck through", async () => {
    const me = await signedIn("Fake View");
    const a = await tap({ aoId: AO2, day: "2027-01-19" });
    if (!a.ok) throw new Error(a.reason);
    await tap({ aoId: AO1 });
    await undo(a.entryId);

    const view = await loadLogView(db, me, NOW);
    if (view.state !== "open") throw new Error("expected open");
    expect(view.recentAoIds).toEqual([AO1]);
    expect(view.total).toBe(1);
    // Every day of the season so far: 12.1 to 1.20 is 51 days.
    expect(view.days).toHaveLength(51);
    expect(view.days[0].day).toBe("2027-01-20");
    expect(view.days.at(-1)?.day).toBe("2026-12-01");
    expect(view.days[0].label).toMatch(/^Today, Wed/);
    expect(view.live).toEqual([{ activityId: ACT, aoId: AO1, day: TODAY, isPost: true }]);

    const history = await loadHistory(db, me, NOW);
    expect(history?.rows.map((r) => [r.day, r.voidedBy, r.canUndo])).toEqual([
      [TODAY, null, true],
      ["2027-01-19", "you", false],
    ]);
  });

  it("says when the season has not opened", async () => {
    const me = await signedIn("Fake Early");
    const view = await loadLogView(db, me, new Date("2026-11-20T18:00:00Z"));
    expect(view).toEqual({
      state: "closed",
      message: "Opens December 1",
      upcoming: true,
      today: "2026-11-20",
      timezone: "America/Chicago",
    });
  });
});

describe("log-lines", () => {
  const line = { id: "x", capCount: 1, capPeriod: "day" as const, perAo: true, seasonCap: null };
  it("marks a per-AO line used up only for the AO and day that were logged", () => {
    const live = [{ activityId: "x", aoId: "a", day: "2027-01-05", isPost: false }];
    expect(isUsedUp(line, live, "2027-01-05", "a")).toBe(true);
    expect(isUsedUp(line, live, "2027-01-05", "b")).toBe(false);
    expect(isUsedUp(line, live, "2027-01-06", "a")).toBe(false);
  });
  it("honors a weekly cap and a season cap", () => {
    const week = { ...line, perAo: false, capPeriod: "week" as const, seasonCap: 2 };
    const live = [{ activityId: "x", aoId: null, day: "2027-01-04", isPost: false }];
    expect(isUsedUp(week, live, "2027-01-09", null)).toBe(true);
    expect(isUsedUp(week, live, "2027-01-11", null)).toBe(false);
    const two = [...live, { activityId: "x", aoId: null, day: "2027-01-12", isPost: false }];
    expect(isUsedUp(week, two, "2027-01-20", null)).toBe(true);
  });
  it("words caps and days", () => {
    expect(capText(line)).toBe("Once per AO a day");
    expect(capText({ ...line, perAo: false, capCount: 3 })).toBe("3 times a day");
    expect(dayChoices("2027-01-01", "2027-03-31", "2027-03-31")).toHaveLength(90);
  });
});

describe("dayGroups", () => {
  // 2027-01-20 is a Wednesday. The days run Mon 1.11 to Wed 1.20 and back to Fri 1.1.
  const days = dayChoices("2027-01-01", "2027-01-20", "2027-01-20");
  const groups = dayGroups(days, "2027-01-20");

  it("splits Monday to Sunday, newest first, and names the weeks", () => {
    expect(groups.map((g) => g.label)).toEqual(["This week", "Last week", "Week of Mon, Jan 4", "Week of Mon, Dec 28"]);
    expect(groups[0].days.map((d) => d.day)).toEqual(["2027-01-20", "2027-01-19", "2027-01-18"]);
    expect(groups[1].days.map((d) => d.day)).toEqual(["2027-01-17", "2027-01-16", "2027-01-15", "2027-01-14", "2027-01-13", "2027-01-12", "2027-01-11"]);
    expect(groups.at(-1)?.days.map((d) => d.day)).toEqual(["2027-01-03", "2027-01-02", "2027-01-01"]);
  });

  it("holds every day once, in the order it came", () => {
    expect(groups.flatMap((g) => g.days)).toEqual(days);
  });
});

describe("the log view after the season", () => {
  // Years 1999 to 2002 start before every other test's seasons, so nothing here
  // changes which season another file's clock finds current.
  const SEASONS = [
    { id: "roll-a", startsOn: "2001-01-01", endsOn: "2001-01-10", graceDays: 2 },
    { id: "roll-b", startsOn: "2001-02-01", endsOn: "2001-02-10", graceDays: 2 },
    { id: "roll-c", startsOn: "2002-01-01", endsOn: "2002-01-10", graceDays: 2 },
  ];
  const pilot = { id: "roll-pilot", startsOn: "1999-01-01", endsOn: "1999-01-10", graceDays: 0, isPublic: false };

  beforeAll(async () => {
    await db.insert(season).values([...SEASONS, pilot].map((x) => ({ ...x, name: x.id, tiers: [{ name: "Bronze", points: 5 }] })));
  });

  it("opens on a successor that is loaded early, and keeps 'ended' for the season with none", async () => {
    const me = await signedIn("Fake Rollover");
    // roll-a ended 1.10 and its last loggable day was 1.12; roll-b starts 2.1.
    expect(await loadLogView(db, me, new Date("2001-01-15T18:00:00Z"))).toMatchObject({
      state: "closed",
      message: "Opens February 1",
      upcoming: true,
    });
    // Every season has ended by 2150, so there is no successor: the newest one that
    // started says it has ended and names its last day. (The other test files'
    // seasons share this database, so it is read back rather than named.)
    const later = new Date("2150-01-15T18:00:00Z");
    const newest = await latestStartedSeason(db, later);
    if (!newest) throw new Error("expected a started season");
    const view = await loadLogView(db, me, later);
    expect(view).toMatchObject({
      state: "closed",
      message: `This challenge has ended. The last day to log was ${longDay(lastLoggableDay(newest))}.`,
      upcoming: false,
    });
  });

  it("is still open in the grace days", async () => {
    const me = await signedIn("Fake Grace");
    const view = await loadLogView(db, me, new Date("2002-01-12T18:00:00Z"));
    expect(view.state).toBe("open");
    // From the first day to endsOn: grace days add no day to the picker.
    if (view.state === "open") expect([view.days[0].day, view.days.at(-1)?.day]).toEqual(["2002-01-10", "2002-01-01"]);
  });

  it("finds the newest public season that has started, and never the pilot", async () => {
    const at = (iso: string) => latestStartedSeason(db, new Date(iso));
    expect((await at("2002-01-15T18:00:00Z"))?.id).toBe("roll-c");
    expect((await at("2003-01-05T18:00:00Z"))?.id).toBe("roll-c");
    // The hidden pilot is current while it runs, and still never shows as a finished season.
    expect((await currentSeason(db, new Date("1999-01-05T18:00:00Z")))?.id).toBe("roll-pilot");
    expect(await at("1999-01-05T18:00:00Z")).toBeUndefined();
    // A season loaded early does not hide the one that just ended.
    expect((await at("2001-01-15T18:00:00Z"))?.id).toBe("roll-a");
    // roll-b is current but has not started, so My page's season is the finished one.
    expect((await seasonForPax(db, new Date("2001-01-15T18:00:00Z")))?.id).toBe("roll-a");
    expect((await seasonForPax(db, new Date("2001-02-05T18:00:00Z")))?.id).toBe("roll-b");
  });
});

describe("every line and its rules", () => {
  it("returns an expired special with all its rule versions, and marks the post line", async () => {
    const me = await signedIn("Fake Specials");
    const id = "A-expired";
    await db.insert(activity).values({
      id, seasonId: SEASON, slug: "expired", name: "Fake expired special", section: "special", kind: "claim",
      startsOn: "2027-01-01", endsOn: "2027-01-05", updatedBy: "test",
    });
    await db.insert(activityRule).values([
      { id: `${id}-v1`, activityId: id, version: 1, points: 2, capPeriod: "season", effectiveFrom: "2027-01-01", createdBy: "test" },
      { id: `${id}-v2`, activityId: id, version: 2, points: 5, capPeriod: "season", effectiveFrom: "2027-01-03", createdBy: "test" },
      // Starts after today (1.20): no day a PAX can pick uses it, so it is not sent.
      { id: `${id}-v3`, activityId: id, version: 3, points: 9, capPeriod: "season", effectiveFrom: "2027-02-01", createdBy: "test" },
    ]);
    await db.update(activity).set({ status: "published" }).where(eq(activity.id, id));

    const view = await loadLogView(db, me, NOW);
    if (view.state !== "open") throw new Error("expected open");
    const line = view.lines.find((l) => l.id === id);
    expect(line?.rules.map((r) => [r.version, r.points])).toEqual(expect.arrayContaining([[1, 2], [2, 5]]));
    expect(line?.rules).toHaveLength(2);
    expect(lineOn(line!, "2027-01-02")?.points).toBe(2);
    expect(lineOn(line!, "2027-01-04")?.points).toBe(5);
    expect(lineOn(line!, "2027-01-06")).toBeNull();
    // A day it is not open draws the price in force today, not the one from 2.1.
    expect(lineNewest(line!)?.points).toBe(5);
    expect(postLineOf(view.lines)?.id).toBe(ACT);
    expect(view.lines.find((l) => l.id === ACT)?.isPost).toBe(true);
  });
});

describe("a fork season: another post slug, zone, dates and tier names", () => {
  // 11:30 pm on 2039-02-09 in Denver, already 02-10 in Chicago and UTC, so a
  // view that used the Central fallback or UTC would name the wrong day.
  const MIDWEEK = new Date("2039-02-10T06:30:00Z");
  const forkTap = (paxId: string, day: string, now: Date) =>
    credit(db, { paxId, activityId: FORK.postId, aoId: FORK.aoId, day, source: "pax", actor: `pax:${paxId}`, requestId: randomUUID() }, now);

  beforeAll(async () => {
    await loadForkSeason(db);
  });

  it("finds its post line by data and follows the Denver date", async () => {
    const me = await forkPax(db, `fork-${randomUUID().slice(0, 8)}`);
    const view = await loadLogView(db, me, MIDWEEK);
    if (view.state !== "open") throw new Error("expected open");
    const post = postLineOf(view.lines);
    expect(post).toMatchObject({ id: FORK.postId, slug: "beatdown", isPost: true });
    expect(post?.slug).not.toBe("post");
    expect(view.today).toBe("2039-02-09");
    expect(view.days[0].day).toBe("2039-02-09");
    expect(view.days.at(-1)?.day).toBe(FORK.startsOn);
    expect(view.tiers.map((t) => t.name)).toEqual(["Iron", "Steel"]);
  });

  it("lets a PAX log until its own last loggable day and refuses the day after", async () => {
    const me = await forkPax(db, `fork-${randomUUID().slice(0, 8)}`);
    // 11:30 pm on 5.10 in Denver, already 5.11 in Chicago: still the last day to log.
    const lastDay = new Date("2039-05-11T05:30:00Z");
    expect(await forkTap(me, FORK.startsOn, lastDay)).toMatchObject({ ok: true });
    const closed = new Date("2039-05-11T18:00:00Z");
    expect(await forkTap(me, "2039-05-03", closed)).toEqual({ ok: false, reason: LOGGING_CLOSED });
  });
});

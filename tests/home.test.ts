import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { activity, activityRule, ao, attendanceHold, heartbeat, ledgerEntry, pax, paxToken, season } from "@/db/schema";

// The sync status read can be made to fail.
const sync = vi.hoisted(() => ({ fail: false }));
vi.mock("@/app/lib/attendance", async (load) => {
  const real = await load<typeof import("@/app/lib/attendance")>();
  return {
    ...real,
    syncStatus: (...args: Parameters<typeof real.syncStatus>) =>
      sync.fail ? Promise.reject(new Error("fake read failure")) : real.syncStatus(...args),
  };
});

const { loadNotices, quietDays } = await import("@/app/lib/home-notices");
const { loadRoster } = await import("@/app/lib/organizer-view");
const { credit, voidEntry } = await import("@/app/lib/ledger");
const { addProgress } = await import("@/app/lib/progress");

const db = getDb();
const tag = randomUUID().slice(0, 8);
const ID = `home-${tag}`;
const SPECIAL = `${ID}-march`;
const POST = `${ID}-post`;
const MILES = `${ID}-miles`;
const GAUNTLET = `${ID}-gauntlet`;
const COUNTS = `${ID}-ao`;

// A finished, pilot season of long ago, so no other test file ever picks it up.
const DATES = { startsOn: "2011-01-01", endsOn: "2011-03-31" };
const at = (day: string) => new Date(`${day}T18:00:00Z`);
const NOW = at("2011-02-09"); // a Wednesday, so the Gauntlet list is closed

let row: typeof season.$inferSelect;
let counted: string[] = [];
let n = 0;

async function newPax(over: Partial<typeof pax.$inferInsert> = {}, signedIn = true) {
  const id = `${ID}-pax-${n++}`;
  await db.insert(pax).values({ id, name: `Fake Home ${tag} ${n}`, createdAt: at("2011-01-01"), ...over });
  if (signedIn) await session(id);
  return id;
}
const session = (paxId: string) =>
  db.insert(paxToken).values({ id: `${paxId}-session`, tokenHash: `${paxId}-session`, paxId, kind: "session", expiresAt: at("2012-01-01"), createdBy: "test" });

async function line(id: string, over: Partial<typeof activity.$inferInsert>) {
  await db.insert(activity).values({
    id,
    seasonId: ID,
    slug: id.slice(ID.length + 1),
    name: `Fake ${id}`,
    section: "special",
    kind: "claim",
    updatedBy: "test",
    ...over,
  });
}
const price = (activityId: string, target?: number) =>
  db.insert(activityRule).values({
    id: `${activityId}-v1`,
    activityId,
    version: 1,
    points: 1,
    target,
    capPeriod: "day",
    effectiveFrom: DATES.startsOn,
    createdBy: "test",
  });

const setStatus = (id: string, status: "draft" | "published") => db.update(activity).set({ status }).where(eq(activity.id, id));

const notices = async (s = row, now = NOW) => loadNotices(db, s, await loadRoster(db, s), now);

/** The number at the front of the notice that goes to `href`, or 0 when it is not there. */
async function howMany(href: string, now = NOW) {
  const notice = (await notices(row, now)).find((x) => x.href === href);
  return notice ? Number.parseInt(notice.words, 10) : 0;
}
const find = async (href: string, over: Partial<typeof season.$inferSelect> = {}, now = NOW) =>
  (await notices({ ...row, ...over }, now)).find((x) => x.href === href);

beforeAll(async () => {
  await db.insert(season).values({ id: ID, name: "Fake home season", ...DATES, isPublic: false, tiers: [] });
  [row] = await db.select().from(season).where(eq(season.id, ID));
  await line(POST, { slug: "post", name: "Post", status: "draft", section: "core" });
  await price(POST);
  await setStatus(POST, "published");
  await line(MILES, { kind: "counter", unit: "miles", status: "draft" });
  await price(MILES, 50);
  await setStatus(MILES, "published");
  await line(GAUNTLET, { kind: "award", status: "draft" });
  await price(GAUNTLET);
  counted = (await db.update(ao).set({ inGauntlet: false }).where(eq(ao.inGauntlet, true)).returning({ id: ao.id })).map((a) => a.id);
});

afterAll(async () => {
  await db.delete(attendanceHold);
  if (counted.length) await db.update(ao).set({ inGauntlet: true }).where(inArray(ao.id, counted));
});

beforeEach(async () => {
  sync.fail = false;
  await db.delete(attendanceHold);
  await db.delete(heartbeat).where(inArray(heartbeat.job, ["attendance", "attendance-failed"]));
});

// The Gauntlet is off, with no AO that counts, unless a test turns it on.
afterEach(async () => {
  await setStatus(GAUNTLET, "draft");
  await db.update(ao).set({ inGauntlet: false }).where(eq(ao.id, COUNTS));
});

describe("the attendance notice", () => {
  const on = { autopilot: "shadow" as const, autopilotSince: at("2011-02-01") };
  const HREF = "/organizer/attendance";

  it("is not there while the sync is off, or ran in time", async () => {
    expect(await find(HREF)).toBeUndefined();
    await db.insert(heartbeat).values({ job: "attendance", at: at("2011-02-09"), detail: "ok" });
    expect(await find(HREF, on)).toBeUndefined();
  });

  it("names the day it last ran, or says it never has", async () => {
    expect(await find(HREF, on)).toEqual({
      words: "Attendance sync stopped",
      detail: "It has not worked since it was turned on",
      href: HREF,
    });
    await db.insert(heartbeat).values({ job: "attendance", at: at("2011-02-07"), detail: "ok" });
    expect((await find(HREF, on))?.detail).toBe("It last ran Mon, Feb 7");
  });

  it("stops with the last day to log, when the daily run stops", async () => {
    const late = { ...on, graceDays: 6 };
    expect(await find(HREF, late, at("2011-04-06"))).toBeDefined();
    expect(await find(HREF, late, at("2011-04-07"))).toBeUndefined();
  });

  it("says so when the status cannot be read", async () => {
    sync.fail = true;
    expect((await find(HREF))?.words).toBe("The attendance sync status could not be read");
  });

  it("counts removals that wait, and nothing once they are accepted", async () => {
    await db.insert(attendanceHold).values({ fingerprint: tag, rows: 14, workouts: [] });
    expect(await find(HREF)).toMatchObject({ words: "14 attendance removals waiting", detail: "Check them, then accept" });
    await db.insert(attendanceHold).values({ fingerprint: `${tag}-2`, rows: 11, workouts: [] });
    expect(await find(HREF)).toMatchObject({ words: "2 lists of attendance removals waiting" });
    await db.update(attendanceHold).set({ acceptedAt: at("2011-02-09"), acceptedBy: "org:test" });
    expect(await find(HREF)).toBeUndefined();
  });
});

describe("the Gauntlet notice", () => {
  const HREF = "/organizer/aos";

  it("needs the line published, the season not over and no AO that counts", async () => {
    expect(await find(HREF)).toBeUndefined();
    await setStatus(GAUNTLET, "published");

    // Closed: the day it opens again. Open, on the 1st or before the season: what to do.
    expect((await find(HREF))?.detail).toBe("The list opens again on March 1");
    expect((await find(HREF, {}, at("2011-03-01")))?.detail).toBe("Pick them on the AOs page");
    expect((await find(HREF, {}, at("2010-12-20")))?.detail).toBe("Pick them on the AOs page");
    expect((await find(HREF))?.words).toBe("No AOs count for the Gauntlet");
    // From March 2 the list does not open again before the season ends.
    expect(await find(HREF, {}, at("2011-03-02"))).toBeUndefined();
    expect(await find(HREF, {}, at("2011-04-01"))).toBeUndefined();

    await db.insert(ao).values({ id: COUNTS, name: `Fake Home AO ${tag}`, inGauntlet: true });
    expect(await find(HREF)).toBeUndefined();
    await db.update(ao).set({ active: false }).where(eq(ao.id, COUNTS));
    expect(await find(HREF)).toBeDefined();
  });
});

describe("the special with no points", () => {
  const HREF = `/organizer/specials/${SPECIAL}`;

  it("shows a hidden, unpriced line, with its opening day only when it has one", async () => {
    await line(SPECIAL, { name: "March special", status: "draft" });
    expect(await find(HREF)).toEqual({ words: "March special has no points yet", detail: undefined, href: HREF });
    await db.update(activity).set({ startsOn: "2011-03-01" }).where(eq(activity.id, SPECIAL));
    expect((await find(HREF))?.detail).toBe("It opens March 1");
    await price(SPECIAL);
    expect(await find(HREF)).toBeUndefined();
  });

  it("never asks about an award", async () => {
    await line(`${ID}-award`, { kind: "award", status: "draft" });
    expect(await find(`/organizer/specials/${ID}-award`)).toBeUndefined();
  });
});

describe("the PAX notices", () => {
  const OUT = "/organizer/pax?show=signed-out";
  const QUIET = "/organizer/pax?show=quiet";

  it("counts active PAX no phone has signed in as, and a new link does not put one back", async () => {
    const before = await howMany(OUT);
    const id = await newPax({}, false);
    await newPax({ status: "hidden" }, false);
    await newPax({ status: "pending" }, false);
    expect(await howMany(OUT)).toBe(before + 1);
    await session(id);
    await db.update(paxToken).set({ revokedAt: at("2011-02-01") }).where(and(eq(paxToken.paxId, id), eq(paxToken.kind, "session")));
    expect(await howMany(OUT)).toBe(before);
  });

  it("counts quiet PAX, and never one who has not signed in", async () => {
    const before = await howMany(QUIET);
    await newPax();
    await newPax({}, false);
    expect(await howMany(QUIET)).toBe(before + 1);
  });

  it("forgets a log that was undone", async () => {
    const id = await newPax();
    const saved = await credit(db, {
      paxId: id, activityId: POST, day: "2011-02-08", source: "organizer", actor: "org:test", requestId: randomUUID(),
    });
    if (!saved.ok) throw new Error(saved.reason);
    const lastDay = async () => (await loadRoster(db, row)).find((r) => r.id === id)!.lastDay;
    expect(await lastDay()).toBe("2011-02-08");
    await voidEntry(db, { entryId: saved.entry.id, source: "organizer", actor: "org:test", requestId: randomUUID(), note: "Fake" });
    expect(await lastDay()).toBeNull();
  });

  it("counts an amount toward a target as logging, until it is undone", async () => {
    const id = await newPax();
    const before = await howMany(QUIET);
    const saved = await addProgress(
      db,
      { paxId: id, activityId: MILES, amount: 3, day: "2011-02-08", source: "pax", actor: `pax:${id}`, requestId: randomUUID() },
      NOW,
    );
    if (!saved.ok) throw new Error(saved.reason);
    const mine = async () => (await loadRoster(db, row)).find((r) => r.id === id)!;
    expect(await mine()).toMatchObject({ lastDay: "2011-02-08", points: 0 });
    expect(await howMany(QUIET)).toBe(before - 1);
    const [entry] = await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, id));
    await voidEntry(db, { entryId: entry.id, source: "organizer", actor: "org:test", requestId: randomUUID(), note: "Fake" });
    expect((await mine()).lastDay).toBeNull();
  });

  it("takes the day a PAX was added from the season's clock, not UTC", async () => {
    // 11 pm Central on January 10.
    const id = await newPax({ createdAt: new Date("2011-01-11T05:00:00Z") });
    const added = (await loadRoster(db, row)).find((r) => r.id === id)!;
    expect(added).toMatchObject({ addedOn: "2011-01-10", signedIn: true });
  });
});

it("lists broken things first", async () => {
  await setStatus(GAUNTLET, "published");
  await db.insert(attendanceHold).values({ fingerprint: tag, rows: 14, workouts: [] });
  await line(`${ID}-second`, { name: "Fake second special", status: "draft" });
  await newPax({}, false);
  await newPax();
  const all = await notices({ ...row, autopilot: "shadow", autopilotSince: at("2011-02-01") });
  expect(all.map((x) => x.href)).toEqual([
    "/organizer/attendance",
    "/organizer/attendance",
    "/organizer/aos",
    `/organizer/specials/${ID}-second`,
    "/organizer/pax?show=signed-out",
    "/organizer/pax?show=quiet",
  ]);
  expect(all[0].words).toBe("Attendance sync stopped");
});

describe("quietDays", () => {
  const who: Parameters<typeof quietDays>[0] = { status: "active", signedIn: true, lastDay: "2011-02-01", addedOn: "2011-01-01" };

  it.each<[string, Partial<typeof who>, string, number | null]>([
    ["9 days", {}, "2011-02-10", null],
    ["10 days", {}, "2011-02-11", 10],
    ["never logged, added 10 days ago", { lastDay: null, addedOn: "2011-02-01" }, "2011-02-11", 10],
    ["added 3 days ago in week five", { lastDay: null, addedOn: "2011-01-30" }, "2011-02-02", null],
    ["logged before the day they were added", { lastDay: "2011-01-05", addedOn: "2011-02-01" }, "2011-02-10", null],
    ["the first ten days of the season", { lastDay: null, addedOn: "2010-12-01" }, "2011-01-10", null],
    ["day eleven of the season", { lastDay: null, addedOn: "2010-12-01" }, "2011-01-11", 10],
    ["the last day", {}, "2011-03-31", 58],
    ["the day after it ends", {}, "2011-04-01", null],
    ["before it starts", {}, "2010-12-31", null],
    ["hidden", { status: "hidden" }, "2011-02-11", null],
    ["waiting", { status: "pending" }, "2011-02-11", null],
    ["never signed in", { signedIn: false }, "2011-02-11", null],
  ])("%s", (_what, over, today, expected) => {
    expect(quietDays({ ...who, ...over }, DATES, today)).toBe(expected);
  });
});

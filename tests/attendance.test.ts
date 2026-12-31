import { randomUUID } from "node:crypto";
import { eq, inArray, isNull } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { region } from "@/app/lib/region";
import type { F3Api } from "@/app/lib/f3-nation";
import { getDb } from "@/db/client";
import { activity, activityRule, ao, attendanceHold, eventAttendance, heartbeat, ledgerEntry, pax, paxToken, season } from "@/db/schema";
import { fakeF3, fixtureState, type FakeAttendance, type FakeState } from "./helpers/fake-f3";

// requireOrganizer reads the session cookie, which only exists inside a
// request. Its own tests are in organizer.test.ts. Here it is signed in or out.
const auth = vi.hoisted(() => ({ signedIn: true }));
vi.mock("@/app/lib/auth", () => ({
  requireOrganizer: vi.fn(() => {
    if (!auth.signedIn) return Promise.reject(Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/organizer/sign-in;307;" }));
    return Promise.resolve({ actor: "org:att-organizer", name: "Fake Organizer" });
  }),
}));
vi.mock("next/cache", () => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));
// The cron route asks for the current season, which depends on the real date
// and on other test files' seasons. Here it is this file's season.
const current = vi.hoisted((): { season: unknown } => ({ season: undefined }));
vi.mock("@/app/lib/season", () => ({ currentSeason: () => Promise.resolve(current.season) }));
// The awards that run at the end of the cron. Their own tests are in
// awards.test.ts. Here they can be made to fail.
const awardsFail = vi.hoisted(() => ({ on: false }));
vi.mock("@/app/lib/awards", async (load) => {
  const real = await load<typeof import("@/app/lib/awards")>();
  return {
    ...real,
    evaluateEveryone: (...args: Parameters<typeof real.evaluateEveryone>) =>
      awardsFail.on ? Promise.reject(new Error("fake awards failure")) : real.evaluateEveryone(...args),
  };
});

const { requireOrganizer } = await import("@/app/lib/auth");
const { compare, findRange, keyTest, linkByName, MAX_REMOVALS, removalHolds, runsAt, syncAttendance, syncBanner, syncStatus, syncStatusOf, syncSummary, unlinkedUsers } = await import("@/app/lib/attendance");
const { f3Nation } = await import("@/app/lib/f3-nation");
const { localToday } = await import("@/app/lib/dates");
const { findPax } = await import("@/app/lib/pax-session");
const { GET: cron } = await import("@/app/api/cron/attendance/route");
const actions = await import("@/app/organizer/(signed-in)/attendance/actions");

const db = getDb();
const tag = randomUUID().slice(0, 8);
const KEY = "fake-test-key-not-a-real-one";
const RANGE = { from: "2033-02-01", to: "2033-02-14" };
const SEASON = "ATT";
const NORTH = "att-ao-north";
const SOUTH = "att-ao-south";
// Invented F3 user ids, as in tests/fixtures.
const ALPHA = { id: "att-alpha", userId: 730001 };
const BRAVO = { id: "att-bravo", userId: 730002 };
const DELTA = { id: "att-delta", userId: 730004 }; // only ever on a sign-up list
const CROWD = Array.from({ length: MAX_REMOVALS + 1 }, (_, i) => ({ id: `att-crowd-${i}`, userId: 731000 + i }));

const api = (state: FakeState, override?: Parameters<typeof fakeF3>[1]) => {
  const fake = fakeF3(state, override);
  return { fake, client: f3Nation({ key: KEY, f3: region.f3!, fetch: fake.fetch, retryAfterMs: 1 }) };
};
const sync = (state: FakeState, override?: Parameters<typeof fakeF3>[1]) => {
  const { fake, client } = api(state, override);
  return syncAttendance(db, client, RANGE).then((result) => ({ result, fake }));
};
const stored = () =>
  db.select().from(eventAttendance).orderBy(eventAttendance.eventInstanceId, eventAttendance.paxId, eventAttendance.role);
const live = async () =>
  (await stored()).filter((r) => r.removedAt === null).map((r) => `${r.eventInstanceId} ${r.paxId} ${r.role}`);
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  Object.entries(fields).forEach(([k, v]) => f.set(k, v));
  return f;
};
const rid = () => ({ requestId: randomUUID() });
const ledgerCount = () => db.$count(ledgerEntry);
const row = (userId: number, type = "pax", planned = false): FakeAttendance => ({
  id: Math.floor(Math.random() * 1e9),
  userId,
  eventInstanceId: 0,
  isPlanned: planned,
  meta: null,
  created: "2033-02-10T12:00:00Z",
  attendanceType: type,
  user: { id: userId, f3Name: `Fake User ${userId}` },
});

const FIRST_RUN = [
  "820001 att-alpha q",
  "820001 att-bravo pax",
  "820002 att-alpha pax",
  "820002 att-bravo q",
  "820005 att-bravo q",
];

beforeAll(async () => {
  await db.insert(season).values({
    id: SEASON, name: "Attendance test", startsOn: "2033-01-01", endsOn: "2033-03-31", tiers: [{ name: "Bronze", points: 50 }],
  });
  await db.insert(ao).values([
    { id: NORTH, name: `Att North ${tag}`, f3OrgId: 910001 },
    { id: SOUTH, name: `Att South ${tag}`, f3OrgId: 910002 },
  ]);
  await db.insert(pax).values(
    [ALPHA, BRAVO, DELTA, ...CROWD].map((p) => ({ id: p.id, name: `Fake ${p.id} ${tag}`, f3UserId: p.userId })),
  );
  // A PAX no organizer has linked: never stored, whatever F3 says.
  await db.insert(pax).values({ id: "att-unlinked", name: `Fake unlinked ${tag}` });
  await db.insert(activity).values({
    id: `${SEASON}-post`, seasonId: SEASON, slug: "post", name: "Post at an AO", section: "core", kind: "claim",
    aoKind: "any_post", isPost: true, updatedBy: "test",
  });
  await db.insert(activityRule).values({
    id: `${SEASON}-post-v1`, activityId: `${SEASON}-post`, version: 1, points: 1, capPeriod: "day", perAo: true,
    effectiveFrom: "2033-01-01", createdBy: "test",
  });
  await db.update(activity).set({ status: "published" }).where(eq(activity.id, `${SEASON}-post`));
});

beforeEach(async () => {
  await db.delete(eventAttendance);
  await db.delete(attendanceHold);
  auth.signedIn = true;
  // The F3 path and status go to the server log. Kept quiet here, and checked where it matters.
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.mocked(console.error).mockRestore());
const logged = () => vi.mocked(console.error).mock.calls.map((c) => c.join(" ")).join("\n");

describe("syncAttendance", () => {
  it("stores linked PAX at matched AOs, skips closed workouts, and lists the AO it does not know", async () => {
    const ledger = await ledgerCount();
    const { result, fake } = await sync(fixtureState());
    expect(result).toEqual({
      ok: true,
      workouts: 4,
      closed: 1,
      unknownAos: [{ orgId: 910003, name: "Fake AO Elsewhere" }],
      rows: 5,
      added: 5,
      removed: 0,
      unlinked: 2,
    });
    expect(await live()).toEqual(FIRST_RUN);
    const [one] = await db.select().from(eventAttendance).where(eq(eventAttendance.eventInstanceId, 820002));
    expect(one).toMatchObject({ aoId: SOUTH, eventDate: "2033-02-10" });
    // The closed workout's attendance is never asked for.
    expect(fake.calls.map((c) => c.url.pathname)).not.toContain("/v1/attendance/event-instance/820003");
    expect(fake.calls.every((c) => c.method === "GET")).toBe(true);
    expect(await ledgerCount()).toBe(ledger);
    expect(syncSummary("shadow", result as Extract<typeof result, { ok: true }>)).toBe(
      "Shadow: 4 workouts, 5 rows for PAX (5 new), 0 removed, 2 rows for F3 users not linked. " +
        "Not matched to an AO here, so skipped: Fake AO Elsewhere (910003).",
    );
  });

  describe("planned rows ignored", () => {
    it("asks F3 Nation for actual attendance, not the sign-up list", async () => {
      const { fake } = await sync(fixtureState());
      const asked = fake.calls.filter((c) => c.url.pathname.startsWith("/v1/attendance/"));
      expect(asked.length).toBe(4);
      for (const c of asked) expect(c.url.searchParams.get("isPlanned")).toBe("false");
      expect((await live()).filter((r) => r.includes(DELTA.id))).toEqual([]);
    });

    it("drops a planned row even when F3 Nation sends one", async () => {
      const planned = { ...row(DELTA.userId, "pax", true), eventInstanceId: 820002 };
      const { result } = await sync(fixtureState(), (url) =>
        url.pathname.endsWith("/820002") ? Response.json({ attendance: [planned] }) : undefined,
      );
      expect(result).toMatchObject({ ok: true });
      expect((await live()).filter((r) => r.includes(DELTA.id))).toEqual([]);
    });
  });

  it("changes only lastSeenAt on a second run, and writes no ledger row", async () => {
    const ledger = await ledgerCount();
    await sync(fixtureState());
    const first = await stored();
    await new Promise((r) => setTimeout(r, 20));
    const { result } = await sync(fixtureState());
    expect(result).toMatchObject({ ok: true, rows: 5, added: 0, removed: 0 });
    const second = await stored();
    const allButLastSeen = (r: (typeof first)[number]) => [r.eventInstanceId, r.paxId, r.aoId, r.eventDate, r.role, r.firstSeenAt, r.removedAt];
    expect(Object.keys(second[0]).sort()).toEqual(
      ["aoId", "eventDate", "eventInstanceId", "firstSeenAt", "lastSeenAt", "paxId", "removedAt", "role"],
    );
    expect(second.map(allButLastSeen)).toEqual(first.map(allButLastSeen));
    second.forEach((r, i) => expect(r.lastSeenAt.getTime()).toBeGreaterThan(first[i].lastSeenAt.getTime()));
    expect(await ledgerCount()).toBe(ledger);
  });

  it("does not double a row that a backblast edit reinserted with new ids", async () => {
    await sync(fixtureState());
    const before = await stored();
    const edited = fixtureState();
    // An edit deletes and reinserts: new attendance ids, a new order.
    edited.attendance[820001] = edited.attendance[820001].map((r) => ({ ...r, id: (r.id as number) + 1000, created: "2033-02-11T09:00:00Z" })).reverse();
    const { result } = await sync(edited);
    expect(result).toMatchObject({ ok: true, rows: 5, added: 0, removed: 0 });
    expect((await stored()).map((r) => [r.eventInstanceId, r.paxId, r.role, r.firstSeenAt])).toEqual(
      before.map((r) => [r.eventInstanceId, r.paxId, r.role, r.firstSeenAt]),
    );
  });

  it("marks a removed row, and clears the mark when it comes back", async () => {
    await sync(fixtureState());
    const edited = fixtureState();
    edited.attendance[820001] = edited.attendance[820001].filter((r) => r.userId !== BRAVO.userId);
    const { result } = await sync(edited);
    expect(result).toMatchObject({ ok: true, removed: 1 });
    expect(await live()).toEqual(FIRST_RUN.filter((r) => r !== "820001 att-bravo pax"));
    const [gone] = await db.select().from(eventAttendance).where(eq(eventAttendance.eventInstanceId, 820001)).then((rows) => rows.filter((r) => r.paxId === BRAVO.id));
    expect(gone.removedAt).not.toBeNull();

    const { result: back } = await sync(fixtureState());
    expect(back).toMatchObject({ ok: true, added: 0, removed: 0 });
    expect(await live()).toEqual(FIRST_RUN);
    const [again] = await db.select().from(eventAttendance).where(eq(eventAttendance.eventInstanceId, 820001)).then((rows) => rows.filter((r) => r.paxId === BRAVO.id));
    expect(again.removedAt).toBeNull();
    expect(again.firstSeenAt).toEqual(gone.firstSeenAt);
  });

  it("marks the rows of a workout that was deleted or closed", async () => {
    await sync(fixtureState());
    const edited = fixtureState();
    edited.events = edited.events.filter((e) => e.id !== 820002);
    edited.events.find((e) => e.id === 820005)!.seriesException = "closed";
    const { result } = await sync(edited);
    expect(result).toMatchObject({ ok: true, removed: 3 });
    expect(await live()).toEqual(["820001 att-alpha q", "820001 att-bravo pax"]);
  });

  it("leaves rows alone at a workout whose AO it can no longer match", async () => {
    await sync(fixtureState());
    const edited = fixtureState();
    edited.events.find((e) => e.id === 820002)!.orgId = 910099;
    const { result } = await sync(edited);
    expect(result).toMatchObject({ ok: true, removed: 0 });
    expect(await live()).toEqual(FIRST_RUN);
  });

  describe("changes nothing when it cannot trust what it read", () => {
    const unchanged = async (
      run: () => Promise<{ result: Awaited<ReturnType<typeof syncAttendance>> }>,
      reason: RegExp,
      start = fixtureState(),
    ) => {
      expect(await sync(start).then((r) => r.result.ok)).toBe(true);
      const before = await stored();
      const ledger = await ledgerCount();
      const { result } = await run();
      expect(result).toEqual({ ok: false, reason: expect.stringMatching(reason) as string });
      expect(await stored()).toEqual(before);
      expect(await ledgerCount()).toBe(ledger);
    };

    it("an empty list changes nothing", async () => {
      expect.hasAssertions();
      await unchanged(
        () => sync({ ...fixtureState(), events: [] }),
        /^F3 Nation listed no workouts from Tue, Feb 1 to Mon, Feb 14\. Nothing was changed\. The next daily run tries again\.$/,
      );
    });

    it("a failed call changes nothing, and says so in plain sentences with the path and status only in the log", async () => {
      expect.hasAssertions();
      await unchanged(
        () => sync(fixtureState(), (url) => (url.pathname.endsWith("/820005") ? new Response(null, { status: 502 }) : undefined)),
        /^F3 Nation is busy or down\. Nothing was changed\. The next daily run tries again\.$/,
      );
      expect(logged()).toContain("F3 Nation answered 502 for /v1/attendance/event-instance/820005");
      await unchanged(
        () => sync(fixtureState(), (url) => (url.pathname.endsWith("/820001") ? new Response(null, { status: 401 }) : undefined)),
        /^F3 Nation did not accept the key\. Nothing was changed\. Check that F3_NATION_API_KEY in the server's settings \(SSM\) is right and has not expired\.$/,
      );
    });

    it("a missing field stops the run and changes nothing", async () => {
      expect.hasAssertions();
      const broken = fixtureState();
      Reflect.deleteProperty(broken.attendance[820002][0], "userId");
      await unchanged(
        () => sync(broken),
        /^F3 Nation sent an answer this app cannot read\. Nothing was changed\. Ask the app's maintainer to check the server log\.$/,
      );
      expect(logged()).toMatch(/changed shape at attendance\.0\.userId/);
    });

    it("more than 10 removals changes nothing", async () => {
      const crowded = fixtureState();
      crowded.attendance[820001] = [...crowded.attendance[820001], ...CROWD.map((p) => row(p.userId))];
      // Eleven gone at once looks like F3 Nation broke, not like edits.
      await unchanged(
        () => sync(fixtureState()),
        /^11 attendance rows would be removed in one run, more than 10\. Nothing was changed\./,
        crowded,
      );
      expect(await live()).toHaveLength(FIRST_RUN.length + CROWD.length);
    });

    it("exactly 10 removals go through", async () => {
      const crowded = fixtureState();
      crowded.attendance[820001] = [...crowded.attendance[820001], ...CROWD.map((p) => row(p.userId))];
      await sync(crowded);
      const fewer = fixtureState();
      fewer.attendance[820001] = [...fewer.attendance[820001], row(CROWD[0].userId)];
      const { result } = await sync(fewer);
      expect(result).toMatchObject({ ok: true, removed: MAX_REMOVALS });
    });
  });
});

describe("PAX typed on a backblast, and links by name", () => {
  const KID = { id: "att-kid", name: `Fake Kid ${tag}` };
  const EVENT = 820002;
  /** The fake API with what only BigQuery has: the PAX line of one workout, and the accounts of the region. */
  const rich = (typed: string[], people: { userId: number; f3Name: string }[] = [], state = fixtureState()): F3Api => {
    const { client } = api(state);
    return {
      ...client,
      events: async (from, to) => (await client.events(from, to)).map((e) => (e.id === EVENT ? { ...e, typedPax: typed } : e)),
      people: () => Promise.resolve(people),
    };
  };
  const kidRows = async () => (await live()).filter((r) => r.includes(KID.id));
  const kid = async () => (await db.select().from(pax).where(eq(pax.id, KID.id)))[0];

  beforeEach(async () => {
    await db.insert(pax).values(KID).onConflictDoUpdate({ target: pax.id, set: { f3UserId: null, f3LinkOff: false, status: "active" } });
  });
  afterEach(() => db.update(pax).set({ status: "hidden", f3UserId: null }).where(eq(pax.id, KID.id)));

  it("counts a PAX with no F3 account when their name is typed, and stops when it is taken off", async () => {
    expect(await syncAttendance(db, rich(["Fake Q", KID.name.toUpperCase()]), RANGE)).toMatchObject({ ok: true, rows: 6, added: 6 });
    expect(await kidRows()).toEqual([`${EVENT} ${KID.id} pax`]);
    expect(await syncAttendance(db, rich(["Fake Q"]), RANGE)).toMatchObject({ ok: true, removed: 1 });
    expect(await kidRows()).toEqual([]);
  });

  it("counts nobody for a linked PAX's typed name, but keeps the rows they had before they were linked", async () => {
    await db.update(pax).set({ f3UserId: 739999 }).where(eq(pax.id, KID.id));
    await syncAttendance(db, rich([KID.name]), RANGE);
    expect(await kidRows()).toEqual([]);

    await db.update(pax).set({ f3UserId: null }).where(eq(pax.id, KID.id));
    await syncAttendance(db, rich([KID.name]), RANGE);
    await db.update(pax).set({ f3UserId: 739999 }).where(eq(pax.id, KID.id));
    expect(await syncAttendance(db, rich([KID.name]), RANGE)).toMatchObject({ ok: true, removed: 0 });
    expect(await kidRows()).toEqual([`${EVENT} ${KID.id} pax`]);
  });

  it("links a PAX by name once, and never again after an organizer unlinks them", async () => {
    const people = [{ userId: 739998, f3Name: `${KID.name} (Trailhead)` }];
    expect(await linkByName(db, rich([], people))).toBe(1);
    expect((await kid()).f3UserId).toBe(739998);
    expect(await linkByName(db, rich([], people))).toBe(0);

    expect(await actions.unlinkPaxAction(null, form({ paxId: KID.id, ...rid() }))).toEqual({ ok: true });
    expect(await linkByName(db, rich([], people))).toBe(0);
    expect((await kid()).f3UserId).toBeNull();

    // An organizer's own link lifts that.
    expect(await actions.linkPaxAction(null, form({ paxId: KID.id, f3UserId: "739998", ...rid() }))).toEqual({ ok: true });
    expect(await kid()).toMatchObject({ f3UserId: 739998, f3LinkOff: false });
  });

  it("links nobody from the API, which cannot list a region's accounts", async () => {
    const { client } = api(fixtureState());
    expect(await linkByName(db, client)).toBe(0);
    expect(findRange(client, "2033-02-14").from).toBe("2033-02-01");
    expect(findRange(rich([]), "2033-02-14").from).toBe("2032-11-17");
  });

  it("suggests the PAX typed wherever an unlinked account was", async () => {
    const state = fixtureState();
    for (const id of [820001, 820002, 820005]) state.attendance[id] = [...state.attendance[id], { ...row(739997), eventInstanceId: id, user: { id: 739997, f3Name: "FNG" } }];
    const { client } = api(state);
    const typed: F3Api = { ...client, events: async (from, to) => (await client.events(from, to)).map((e) => ({ ...e, typedPax: [820001, 820002, 820005].includes(e.id) ? [KID.name] : [] })) };
    const found = await unlinkedUsers(db, typed, RANGE);
    expect(found.ok && found.candidates.find((c) => c.userId === 739997)).toEqual({ userId: 739997, f3Name: "FNG", workouts: 3, likely: { paxId: KID.id, shared: 3 } });
  });
});

describe("removals held for an organizer to accept once", () => {
  const form = (fields: Record<string, string>) => {
    const f = new FormData();
    Object.entries(fields).forEach(([k, v]) => f.set(k, v));
    f.set("requestId", randomUUID());
    return f;
  };
  /** The one held set, or null. */
  const removalHold = async (from: typeof db) => {
    const holds = await removalHolds(from);
    expect(holds.length).toBeLessThan(2);
    return holds.at(0) ?? null;
  };
  const accept = (fingerprint: string) => actions.acceptRemovalsAction(null, form({ fingerprint }));
  /** Alpha and Bravo as in the fixtures, plus the crowd at 820001. */
  const crowded = () => {
    const state = fixtureState();
    state.attendance[820001] = [...state.attendance[820001], ...CROWD.map((p) => row(p.userId))];
    return state;
  };
  const CROWD_GONE = /^11 attendance rows would be removed in one run, more than 10\. Nothing was changed\. An organizer can check the workouts and accept the removals on the attendance page\.$/;

  it("refuses, shows the set by AO and day, applies it once after an accept, and needs a new accept for a new set", async () => {
    expect((await sync(crowded())).result).toMatchObject({ ok: true, added: FIRST_RUN.length + CROWD.length });
    const all = await live();

    // Refused: nothing changes, and the set is held with no PAX in it.
    const refused = await sync(fixtureState());
    expect(refused.result).toEqual({ ok: false, reason: expect.stringMatching(CROWD_GONE) as string });
    expect(await live()).toEqual(all);
    const held = await removalHold(db);
    expect(held).toMatchObject({ rows: 11, accepted: false, workouts: [{ aoName: `Att North ${tag}`, day: "2033-02-10", rows: 11 }] });
    expect(JSON.stringify(held)).not.toMatch(/att-crowd|Fake/);

    // Refused again while no one has accepted it, and still the same set.
    expect((await sync(fixtureState())).result.ok).toBe(false);
    expect(await removalHold(db)).toMatchObject({ fingerprint: held!.fingerprint, accepted: false });
    expect(await live()).toEqual(all);

    // Accepted, then applied by the next run, once.
    expect(await accept(held!.fingerprint)).toEqual({ ok: true });
    expect(await accept(held!.fingerprint)).toEqual({ ok: true }); // a second press
    expect(await removalHold(db)).toMatchObject({ accepted: true });
    const [by] = await db.select({ by: attendanceHold.acceptedBy }).from(attendanceHold);
    expect(by.by).toBe("org:att-organizer");
    expect((await sync(fixtureState())).result).toMatchObject({ ok: true, removed: 11 });
    expect(await live()).toEqual(FIRST_RUN);
    expect(await removalHold(db)).toBeNull();

    // The crowd comes back and goes again: the spent accept does not cover it.
    await sync(crowded());
    expect((await sync(fixtureState())).result).toEqual({ ok: false, reason: expect.stringMatching(CROWD_GONE) as string });
    expect(await removalHold(db)).toMatchObject({ accepted: false });
    expect(await live()).toEqual(all);
  });

  it("refuses again and shows the new set when the accepted one has changed", async () => {
    await sync(crowded());
    const all = await live();
    await sync(fixtureState());
    const first = (await removalHold(db))!;
    expect(await accept(first.fingerprint)).toEqual({ ok: true });

    // Bravo's row at 820001 goes too, so 12 rows: not the set accepted.
    const more = fixtureState();
    more.attendance[820001] = more.attendance[820001].filter((r) => r.userId !== BRAVO.userId);
    const { result } = await sync(more);
    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/^12 attendance rows would be removed/) as string });
    expect(await live()).toEqual(all);
    const second = (await removalHold(db))!;
    expect(second).toMatchObject({ rows: 12, accepted: false });
    expect(second.fingerprint).not.toBe(first.fingerprint);
    expect(await db.$count(attendanceHold)).toBe(1);

    // The old accept no longer counts for anything.
    expect(await accept(first.fingerprint)).toEqual({
      ok: false,
      reason: "That list has changed since this page loaded. Reload the page to see the new one.",
    });
    expect((await sync(more)).result.ok).toBe(false);

    expect(await accept(second.fingerprint)).toEqual({ ok: true });
    expect((await sync(more)).result).toMatchObject({ ok: true, removed: 12 });
    expect(await live()).toEqual(FIRST_RUN.filter((r) => r !== "820001 att-bravo pax"));
  });

  it("a run under the limit clears a held set that no longer applies", async () => {
    await sync(crowded());
    await sync(fixtureState());
    expect(await removalHold(db)).not.toBeNull();
    // F3 Nation put the crowd back: nothing to remove, so nothing waits.
    expect((await sync(crowded())).result).toMatchObject({ ok: true, removed: 0 });
    expect(await removalHold(db)).toBeNull();
  });
});

describe("the key test", () => {
  it("returns totals only, from actual attendance", async () => {
    const { client } = api(fixtureState());
    const result = await keyTest(client, RANGE);
    expect(result).toEqual({ ok: true, counted: 4, withRows: 4, medianRatio: 1, oneQ: 3, nameConflicts: 0 });
    expect(JSON.stringify(result)).not.toMatch(/Fake/);
  });

  it("counts an F3 name that changes user id", async () => {
    const state = fixtureState();
    state.attendance[820005][1] = { ...state.attendance[820005][1], userId: 730099, user: { id: 730099, f3Name: "fake alpha" } };
    expect(await keyTest(api(state).client, RANGE)).toMatchObject({ ok: true, nameConflicts: 1 });
  });

  // No zero totals and no shape line: the plain failure Find F3 names gives, with the next step.
  const UNREADABLE = {
    ok: false,
    reason: "F3 Nation sent an answer this app cannot read. Ask the app's maintainer to check the server log.",
  };

  it("fails with a next step on a changed response, and logs where it changed", async () => {
    const broken = fixtureState();
    Reflect.deleteProperty(broken.events[0], "paxCount");
    expect(await keyTest(api(broken).client, RANGE)).toEqual(UNREADABLE);
    expect(logged()).toMatch(/changed shape at eventInstances\.0\.paxCount/);
  });

  it("fails with a next step on an answer that is not JSON", async () => {
    const html = () => new Response("<html><body>Down for maintenance</body></html>", { headers: { "content-type": "text/html" } });
    expect(await keyTest(api(fixtureState(), html).client, RANGE)).toEqual(UNREADABLE);
    expect(logged()).toMatch(/not JSON for \/v1\/event-instance/);
  });
});

describe("GET /api/cron/attendance", () => {
  const call = (auth?: string) =>
    cron(new Request("http://localhost/api/cron/attendance", { headers: auth ? { authorization: auth } : {} }));
  const SECRET = "test-cron-secret-0123456789";
  const NO_AWARDS = { pax: expect.any(Number) as number, paid: 0, voided: 0, held: 0, failed: 0 };
  let fake: ReturnType<typeof fakeF3>;
  const kept = { secret: process.env.CRON_SECRET, key: process.env.F3_NATION_API_KEY };

  beforeEach(async () => {
    process.env.CRON_SECRET = SECRET;
    process.env.F3_NATION_API_KEY = KEY;
    await db.update(season).set({ autopilot: "shadow" }).where(eq(season.id, SEASON));
    current.season = (await db.select().from(season).where(eq(season.id, SEASON)))[0];
    await db.delete(heartbeat).where(inArray(heartbeat.job, ["attendance", "attendance-failed"]));
    fake = fakeF3(fixtureState(localToday("America/Chicago")));
    vi.stubGlobal("fetch", fake.fetch);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const [name, value] of [["CRON_SECRET", kept.secret], ["F3_NATION_API_KEY", kept.key]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("refuses everything when CRON_SECRET is unset, even an empty bearer", async () => {
    delete process.env.CRON_SECRET;
    for (const auth of [undefined, "Bearer ", `Bearer ${SECRET}`]) expect((await call(auth)).status).toBe(401);
    expect(fake.calls).toHaveLength(0);
  });

  it("refuses a missing or wrong bearer token and reads nothing", async () => {
    for (const auth of [undefined, "Bearer nope", SECRET, `Basic ${SECRET}`, `Bearer ${SECRET}x`]) {
      expect((await call(auth)).status).toBe(401);
    }
    expect(fake.calls).toHaveLength(0);
  });

  it("does nothing when the season's sync is off, or when no key is set", async () => {
    await db.update(season).set({ autopilot: "off" }).where(eq(season.id, SEASON));
    current.season = (await db.select().from(season).where(eq(season.id, SEASON)))[0];
    const off = await call(`Bearer ${SECRET}`);
    expect(off.status).toBe(200);
    // Awards still run with the sync off. This season has no award lines, so they pay nothing.
    expect(await off.json()).toEqual({ ran: false, reason: "The attendance sync is off.", awards: NO_AWARDS });

    current.season = { ...(current.season as object), autopilot: "shadow" };
    delete process.env.F3_NATION_API_KEY;
    expect((await call(`Bearer ${SECRET}`)).status).toBe(503);
    expect(fake.calls).toHaveLength(0);
    expect(await db.$count(heartbeat, eq(heartbeat.job, "attendance"))).toBe(0);
  });

  it("in shadow, records attendance and the heartbeat, answers with counts only, and writes no ledger row", async () => {
    const ledger = await ledgerCount();
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({ ran: true, mode: "shadow", workouts: 4, closed: 1, unknownAos: 1, rows: 5, added: 5, removed: 0, unlinked: 2, awards: NO_AWARDS });
    expect(JSON.stringify(body)).not.toMatch(/Fake/);
    expect(await live()).toHaveLength(5);
    const [beat] = await db.select().from(heartbeat).where(eq(heartbeat.job, "attendance"));
    expect(beat.detail).toMatch(/^Shadow: 4 workouts, 5 rows/);
    expect(await ledgerCount()).toBe(ledger);
  });

  it("keeps the sync's answer and heartbeat when the awards fail after it, and answers 500", async () => {
    awardsFail.on = true;
    try {
      const res = await call(`Bearer ${SECRET}`);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({
        ran: true, mode: "shadow", workouts: 4, closed: 1, unknownAos: 1, rows: 5, added: 5, removed: 0, unlinked: 2,
        awards: { error: "The awards did not run. The next daily run tries again." },
      });
      expect(await db.$count(heartbeat, eq(heartbeat.job, "attendance"))).toBe(1);
      expect(logged()).toMatch(/Awards: fake awards failure/);
    } finally {
      awardsFail.on = false;
    }
  });

  it("leaves the good-run heartbeat alone when the run fails, and records why in plain sentences", async () => {
    vi.stubGlobal("fetch", fakeF3({ ...fixtureState(), events: [] }).fetch);
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ ran: false, error: expect.stringMatching(/no workouts .*\. Nothing was changed\. The next daily run tries again\.$/) as string });
    expect(await db.$count(heartbeat, eq(heartbeat.job, "attendance"))).toBe(0);
    const status = await syncStatus(db, current.season as { autopilot: "shadow"; autopilotSince: Date });
    expect(status.failed?.detail).toMatch(/^F3 Nation listed no workouts/);
    expect(status.lastRun).toBeNull();
  });

  it("answers a failed F3 call with plain sentences, and no path or status", async () => {
    await call(`Bearer ${SECRET}`);
    vi.stubGlobal("fetch", fakeF3(fixtureState(localToday("America/Chicago")), () => new Response(null, { status: 503 })).fetch);
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(502);
    const { error } = (await res.json()) as { error: string };
    expect(error).toBe("F3 Nation is busy or down. Nothing was changed. The next daily run tries again.");
    expect(logged()).toMatch(/F3 Nation answered 503 for \/v1\/event-instance/);
    const status = await syncStatus(db, current.season as { autopilot: "shadow"; autopilotSince: Date });
    expect(status.failed?.detail).toBe(error);
    expect(status.lastRun?.detail).toMatch(/^Shadow: /);
    // A good run after it hides the failure again.
    vi.stubGlobal("fetch", fakeF3(fixtureState(localToday("America/Chicago"))).fetch);
    expect((await call(`Bearer ${SECRET}`)).status).toBe(200);
    expect((await syncStatus(db, current.season as { autopilot: "shadow"; autopilotSince: Date })).failed).toBeNull();
  });
});

it.each([
  ["America/Chicago", "about 8 pm Central, 9 pm in daylight time"],
  ["America/New_York", "about 9 pm Eastern, 10 pm in daylight time"],
  ["America/Phoenix", "about 7 pm Mountain"], // no daylight time
])("the daily run, 02:00 UTC, in %s is %s", (timezone, words) => expect(runsAt(timezone, 2027)).toBe(words));

describe("the organizer banner line", () => {
  const now = new Date("2033-02-12T12:00:00Z");
  const ago = (h: number) => new Date(now.getTime() - h * 3_600_000);
  const RUNS = "about 8 pm Central, 9 pm in daylight time";
  const NOT_YET = `No attendance sync has run yet. It runs once a day, ${RUNS}.`;
  // Mode, hours since it was switched, hours since the last good run (or none).
  it.each([
    ["off", 1, null, "Attendance sync is off.", false],
    ["off", 240, null, "Attendance sync is off.", false],
    ["off", 240, 100, "Attendance sync is off.", false],
    ["shadow", 1, null, NOT_YET, false],
    ["shadow", 26, null, NOT_YET, false],
    ["shadow", 27, null, "No attendance sync has worked in the 27 hours since it was switched to shadow. Check the attendance page.", true],
    // Ten days in shadow with the cron refused every time.
    ["shadow", 240, null, "No attendance sync has worked in the 240 hours since it was switched to shadow. Check the attendance page.", true],
    ["on", 30, null, "No attendance sync has worked in the 30 hours since it was switched on. Check the attendance page.", true],
    ["shadow", 240, 0.5, "Last attendance sync: under an hour ago.", false],
    ["shadow", 240, 1, "Last attendance sync: 1 hour ago.", false],
    ["shadow", 240, 26, "Last attendance sync: 26 hours ago.", false],
    ["shadow", 240, 27, "Last attendance sync: 27 hours ago. Check the attendance page.", true],
    // A good run from before the switch does not count: the clock starts at the switch.
    // The grey line names the switch and does not deny that run, which the page still shows.
    ["shadow", 2, 400, `Attendance sync was switched to shadow Feb 12, 4:00 AM CST. The next run is ${RUNS}.`, false],
    ["shadow", 26, 400, `Attendance sync was switched to shadow Feb 11, 4:00 AM CST. The next run is ${RUNS}.`, false],
    ["on", 3, 50, `Attendance sync was switched on Feb 12, 3:00 AM CST. The next run is ${RUNS}.`, false],
    ["shadow", 30, 400, "No attendance sync has worked in the 30 hours since it was switched to shadow. Check the attendance page.", true],
  ] as const)("%s, switched %d h ago, last run %o h ago", (mode, since, run, text, red) => {
    const status = syncStatusOf(
      { autopilot: mode, autopilotSince: ago(since) },
      { run: run === null ? undefined : { at: ago(run), detail: null } },
      now,
    );
    expect(syncBanner(status, "America/Chicago")).toEqual({ text, red });
  });

  it("is grey and off with no season, and red when the status cannot be read", () => {
    expect(syncBanner(null, "America/Chicago")).toEqual({ text: "Attendance sync is off.", red: false });
    expect(syncBanner("unreadable", "America/Chicago")).toMatchObject({ red: true });
  });

  it("shows a failure only when it came after the last good run", () => {
    const season = { autopilot: "shadow" as const, autopilotSince: ago(100) };
    const failed = { at: ago(2), detail: "F3 Nation did not answer." };
    expect(syncStatusOf(season, { run: { at: ago(20), detail: "ok" }, failed }, now).failed).toEqual(failed);
    expect(syncStatusOf(season, { run: { at: ago(1), detail: "ok" }, failed }, now).failed).toBeNull();
    expect(syncStatusOf(season, { failed }, now).failed).toEqual(failed);
  });
});

describe("the comparison with self-logged posts", () => {
  it("counts matches by PAX, AO and day, for linked PAX", async () => {
    await sync(fixtureState());
    // Alpha logged both posts on 2.10, and one at North on 2.11 that F3 has no row for.
    const logged = (source: "pax" | "organizer", aoId: string, day: string) =>
      db.insert(ledgerEntry).values({
        id: randomUUID(), seasonId: SEASON, paxId: ALPHA.id, activityId: `${SEASON}-post`, ruleId: `${SEASON}-post-v1`, aoId,
        kind: "credit", source, activityDate: day, points: 1, claimKey: `${ALPHA.id}|${aoId}|${day}|${source}`,
        actor: source === "pax" ? `pax:${ALPHA.id}` : "org:att", requestId: randomUUID(),
      });
    await logged("pax", NORTH, "2033-02-10");
    await logged("pax", SOUTH, "2033-02-10");
    await logged("pax", NORTH, "2033-02-11");
    // An organizer's row is not a self-log, so it counts nowhere.
    await logged("organizer", NORTH, "2033-02-09");
    // Bravo was at three workouts and logged none of them.
    expect(await compare(db, SEASON, RANGE)).toEqual({ matched: 2, unmatched: 1, rowsOnly: 3 });
  });
});

describe("organizer actions", () => {
  const LINKER = { id: "att-linker", userId: 740001 };
  const OTHER = { id: "att-other", userId: 740002 };
  const links = async () =>
    Object.fromEntries((await db.select({ id: pax.id, u: pax.f3UserId }).from(pax).where(inArray(pax.id, [LINKER.id, OTHER.id]))).map((r) => [r.id, r.u]));

  beforeAll(async () => {
    await db.insert(pax).values([LINKER, OTHER].map((p) => ({ id: p.id, name: `Fake ${p.id} ${tag}` })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["linkPaxAction", { paxId: "x'; --", f3UserId: "740001" }, "Pick a PAX."],
    ["linkPaxAction", { paxId: LINKER.id, f3UserId: "0" }, "That F3 user is not here."],
    ["linkPaxAction", { paxId: LINKER.id, f3UserId: "abc" }, "That F3 user is not here."],
    ["linkPaxAction", { paxId: LINKER.id, f3UserId: "" }, "That F3 user is not here."],
    ["linkPaxAction", { paxId: LINKER.id, f3UserId: "1.5" }, "That F3 user is not here."],
    ["linkPaxAction", { paxId: LINKER.id, f3UserId: "9999999999" }, "That F3 user is not here."],
    ["addF3PaxAction", { f3UserId: "0", name: "Fake Zulu" }, "That F3 user is not here."],
    ["addF3PaxAction", { f3UserId: "740003", name: "  " }, "Enter a name."],
    ["addF3PaxAction", { f3UserId: "740003", name: "x".repeat(61) }, "Keep the name to 60 characters or fewer."],
    ["unlinkPaxAction", { paxId: "" }, "Pick a PAX."],
    ["setModeAction", { seasonId: SEASON, mode: "paused" }, "Pick Off, Shadow or On."],
    ["previewCreditsAction", { seasonId: SEASON, from: "2033-02-30" }, "Reload the page and try again."],
    ["creditBackAction", { seasonId: SEASON }, "Reload the page and try again."],
    ["setModeAction", { seasonId: "../x", mode: "off" }, "That season is not here."],
    ["keyTestAction", { requestId: "" }, "Reload the page and try again."],
    ["runSyncAction", { requestId: "" }, "Reload the page and try again."],
    ["findF3NamesAction", { requestId: "x y" }, "Reload the page and try again."],
    ["acceptRemovalsAction", { fingerprint: "not-a-hash" }, "Reload the page and try again."],
    ["acceptRemovalsAction", { fingerprint: "a".repeat(64), requestId: "" }, "Reload the page and try again."],
  ] as const)("%s refuses %o before anything else", async (name, fields, reason) => {
    const calls = vi.mocked(requireOrganizer).mock.calls.length;
    const before = await links();
    expect(await actions[name](null, form({ ...rid(), ...fields }))).toEqual({ ok: false, reason });
    expect(vi.mocked(requireOrganizer).mock.calls.length).toBe(calls);
    expect(await links()).toEqual(before);
  });

  it("every action refuses a signed-out caller who sends valid input", async () => {
    auth.signedIn = false;
    vi.stubGlobal("fetch", () => Promise.reject(new Error("no call may be made")));
    const valid = {
      linkPaxAction: { paxId: LINKER.id, f3UserId: "740001" },
      addF3PaxAction: { f3UserId: "740003", name: `Fake Signed Out ${tag}` },
      unlinkPaxAction: { paxId: LINKER.id },
      setModeAction: { seasonId: SEASON, mode: "shadow" },
      keyTestAction: {},
      findF3NamesAction: {},
      acceptRemovalsAction: { fingerprint: "a".repeat(64) },
      runSyncAction: {},
      previewCreditsAction: { seasonId: SEASON, from: "2033-01-01" },
      creditBackAction: { seasonId: SEASON, from: "2033-01-01" },
    } as const satisfies Record<keyof typeof actions, Record<string, string>>;
    const [mode] = await db.select({ m: season.autopilot }).from(season).where(eq(season.id, SEASON));
    for (const [name, fields] of Object.entries(valid)) {
      await expect(actions[name as keyof typeof valid](null, form({ ...rid(), ...fields }))).rejects.toMatchObject({
        digest: expect.stringContaining("/organizer/sign-in") as string,
      });
    }
    expect(await links()).toEqual({ [LINKER.id]: null, [OTHER.id]: null });
    expect(await db.$count(pax, eq(pax.f3UserId, 740003))).toBe(0);
    expect((await db.select({ m: season.autopilot }).from(season).where(eq(season.id, SEASON)))[0]).toEqual(mode);
    expect(await db.$count(attendanceHold)).toBe(0);
  });

  it("links a PAX once an organizer confirms, and refuses a second PAX for the same F3 user", async () => {
    const link = (p: string, u: number) => actions.linkPaxAction(null, form({ paxId: p, f3UserId: String(u), ...rid() }));
    expect(await link(LINKER.id, LINKER.userId)).toEqual({ ok: true });
    expect(await link(LINKER.id, LINKER.userId)).toEqual({ ok: true }); // a second press
    expect(await link(OTHER.id, LINKER.userId)).toEqual({ ok: false, reason: "That F3 user is already linked to another PAX." });
    expect(await link(LINKER.id, OTHER.userId)).toEqual({ ok: false, reason: "That PAX is already linked to another F3 user. Unlink them first." });
    expect(await link("att-nobody", OTHER.userId)).toEqual({ ok: false, reason: "That PAX is not here." });
    expect(await links()).toEqual({ [LINKER.id]: LINKER.userId, [OTHER.id]: null });
    await db.update(pax).set({ f3UserId: null }).where(eq(pax.id, LINKER.id));
  });

  it("adds someone new, linked and with a link that works, and changes nobody already here", async () => {
    const add = (u: number, name: string) => actions.addF3PaxAction(null, form({ f3UserId: String(u), name, ...rid() }));
    const added = await add(740003, `  Fake   New ${tag} `);
    if (!added.ok) throw new Error(added.reason);
    expect(added.name).toBe(`Fake New ${tag}`);
    const found = await findPax(db, added.token, "link");
    expect(found).toMatchObject({ name: `Fake New ${tag}`, status: "active" });

    expect(await add(740003, `Fake Again ${tag}`)).toEqual({ ok: false, reason: "That F3 user is already linked to a PAX. For a link, press New link on that PAX." });
    // The same name in another letter case is someone already on the roster, who is not linked by name alone.
    expect(await add(740004, `FAKE ${LINKER.id} ${tag}`)).toEqual({ ok: false, reason: "Another PAX already has that name. Link them instead, or change the name." });
    expect(await links()).toEqual({ [LINKER.id]: null, [OTHER.id]: null });
    expect(await db.$count(pax, inArray(pax.f3UserId, [740003, 740004]))).toBe(1);

    await db.delete(paxToken).where(eq(paxToken.paxId, found!.id));
    await db.delete(pax).where(eq(pax.id, found!.id));
  });

  it("unlinks a PAX and marks their attendance rows removed, so none is credited", async () => {
    await db.update(pax).set({ f3UserId: LINKER.userId }).where(eq(pax.id, LINKER.id));
    await db.insert(eventAttendance).values({ eventInstanceId: 829999, paxId: LINKER.id, aoId: NORTH, eventDate: "2033-02-10", role: "pax" });
    expect(await actions.unlinkPaxAction(null, form({ paxId: LINKER.id, ...rid() }))).toEqual({ ok: true });
    expect(await links()).toEqual({ [LINKER.id]: null, [OTHER.id]: null });
    const [row] = await db.select().from(eventAttendance).where(eq(eventAttendance.paxId, LINKER.id));
    expect(row.removedAt).not.toBeNull();
    expect(await actions.unlinkPaxAction(null, form({ paxId: "att-nobody", ...rid() }))).toEqual({ ok: false, reason: "That PAX is not here." });
  });

  it("switches the season between off and shadow, and keeps when it switched through a save that changes nothing", async () => {
    const mode = async () => (await db.select({ m: season.autopilot }).from(season).where(eq(season.id, SEASON)))[0].m;
    const since = async () => (await db.select({ at: season.autopilotSince }).from(season).where(eq(season.id, SEASON)))[0].at;
    await db.update(season).set({ autopilot: "off", autopilotSince: new Date("2033-01-01T00:00:00Z") }).where(eq(season.id, SEASON));
    expect(await actions.setModeAction(null, form({ seasonId: SEASON, mode: "shadow", ...rid() }))).toEqual({ ok: true });
    expect(await mode()).toBe("shadow");
    const switched = await since();
    expect(Date.now() - switched.getTime()).toBeLessThan(60_000);
    expect(await actions.setModeAction(null, form({ seasonId: SEASON, mode: "shadow", ...rid() }))).toEqual({ ok: true });
    expect(await since()).toEqual(switched);
    expect(await actions.setModeAction(null, form({ seasonId: SEASON, mode: "off", ...rid() }))).toEqual({ ok: true });
    expect(await mode()).toBe("off");
    expect(await actions.setModeAction(null, form({ seasonId: "att-none", mode: "off", ...rid() }))).toEqual({ ok: false, reason: "That season is not here." });
  });

  it("the key test and Find F3 names say so when no key is set, and otherwise read F3 Nation only", async () => {
    const kept = process.env.F3_NATION_API_KEY;
    try {
      delete process.env.F3_NATION_API_KEY;
      for (const name of ["keyTestAction", "findF3NamesAction"] as const) {
        expect(await actions[name](null, form(rid()))).toEqual({
          ok: false,
          reason: "No F3 Nation key is set yet. It goes in the server's settings (SSM) as F3_NATION_API_KEY.",
        });
      }
      vi.stubEnv("ATTENDANCE_SOURCE", "bigquery");
      vi.stubEnv("GOOGLE_SA_JSON", "");
      expect(await actions.keyTestAction(null, form(rid()))).toEqual({
        ok: false,
        reason: "No Google key for F3 Nation's BigQuery is set yet. It goes in the server's settings (SSM) as GOOGLE_SA_JSON.",
      });
      vi.unstubAllEnvs();
      process.env.F3_NATION_API_KEY = KEY;
      const fake = fakeF3(fixtureState(localToday("America/Chicago")));
      vi.stubGlobal("fetch", fake.fetch);
      const test = await actions.keyTestAction(null, form(rid()));
      expect(test).toMatchObject({ ok: true, counted: 4, withRows: 4, medianRatio: 1, oneQ: 3, nameConflicts: 0 });
      expect(JSON.stringify(test)).not.toMatch(/Fake/);
      const found = await actions.findF3NamesAction(null, form(rid()));
      expect(found).toEqual({
        ok: true,
        candidates: [
          { userId: 730003, f3Name: "Fake Charlie", workouts: 1 },
          { userId: 730005, f3Name: "Fake Echo", workouts: 1 },
        ],
      });
      expect(fake.calls.every((c) => c.method === "GET")).toBe(true);
      expect(await db.$count(eventAttendance)).toBe(0);
    } finally {
      if (kept === undefined) delete process.env.F3_NATION_API_KEY;
      else process.env.F3_NATION_API_KEY = kept;
    }
  });

  it("Run it now says why it cannot run, records a failure, and on a good run writes no ledger row and no award", async () => {
    const kept = process.env.F3_NATION_API_KEY;
    const keptSeason = current.season;
    const ledger = await ledgerCount();
    const run = () => actions.runSyncAction(null, form(rid()));
    const setMode = async (autopilot: "off" | "shadow") => {
      await db.update(season).set({ autopilot }).where(eq(season.id, SEASON));
      current.season = (await db.select().from(season).where(eq(season.id, SEASON)))[0];
    };
    const beats = () => db.select().from(heartbeat).where(inArray(heartbeat.job, ["attendance", "attendance-failed"]));
    // The awards would reject if the action ran them.
    awardsFail.on = true;
    try {
      await db.delete(heartbeat).where(inArray(heartbeat.job, ["attendance", "attendance-failed"]));
      process.env.F3_NATION_API_KEY = KEY;
      vi.stubGlobal("fetch", () => Promise.reject(new Error("no call may be made")));
      await setMode("off");
      expect(await run()).toEqual({ ok: false, reason: "The attendance sync is off." });
      await setMode("shadow");
      delete process.env.F3_NATION_API_KEY;
      expect(await run()).toEqual({ ok: false, reason: "F3_NATION_API_KEY is not set." });
      expect(await beats()).toEqual([]);

      process.env.F3_NATION_API_KEY = KEY;
      vi.stubGlobal("fetch", fakeF3({ ...fixtureState(), events: [] }).fetch);
      const failed = await run();
      expect(failed).toMatchObject({ ok: false, reason: expect.stringMatching(/^F3 Nation listed no workouts/) as string });
      expect((await beats()).map((b) => b.job)).toEqual(["attendance-failed"]);

      vi.stubGlobal("fetch", fakeF3(fixtureState(localToday("America/Chicago"))).fetch);
      expect(await run()).toEqual({ ok: true, workouts: 4, added: 5, removed: 0 });
      expect(await live()).toHaveLength(5);
      // A row F3 Nation no longer has is taken off, and the answer says so.
      const [gone] = await db.select().from(eventAttendance).where(isNull(eventAttendance.removedAt)).limit(1);
      await db.insert(eventAttendance).values({ eventInstanceId: 829998, paxId: gone.paxId, aoId: gone.aoId, eventDate: gone.eventDate, role: "pax" });
      expect(await run()).toEqual({ ok: true, workouts: 4, added: 0, removed: 1 });
      expect(await live()).toHaveLength(5);
      expect((await beats()).map((b) => b.job).sort()).toEqual(["attendance", "attendance-failed"]);
      expect(await ledgerCount()).toBe(ledger);
    } finally {
      awardsFail.on = false;
      current.season = keptSeason;
      if (kept === undefined) delete process.env.F3_NATION_API_KEY;
      else process.env.F3_NATION_API_KEY = kept;
    }
  });
});

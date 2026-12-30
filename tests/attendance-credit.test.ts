import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { activityRule, attendanceHold, eventAttendance, heartbeat, ledgerEntry, pax, ao, season } from "@/db/schema";
import { loadScorecard } from "@/db/scorecard-load";
import { readSeasonFile } from "@/db/season-file";
import { fakeF3, type FakeState } from "./helpers/fake-f3";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
      set: (name: string, value: string) => void jar.set(name, value),
    }),
}));
vi.mock("next/cache", () => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("@/app/lib/auth", () => ({ requireOrganizer: () => Promise.resolve({ actor: "org:acr-organizer", name: "Fake Organizer" }) }));

const { runAttendanceSync } = await import("@/app/lib/attendance-run");
const { creditAttendance, creditPieces, GOOD_DAYS, SHADOW_DAYS, stopIsFinal } = await import("@/app/lib/attendance-credit");
const { MAX_REMOVALS, syncRange } = await import("@/app/lib/attendance");
const { evaluateAwards, settleVoid } = await import("@/app/lib/awards");
const { addDays, localToday } = await import("@/app/lib/dates");
const { currentSeason } = await import("@/app/lib/season");
const { credit, lockPax, notVoided, totals, voidEntry } = await import("@/app/lib/ledger");
const { sinceOf, syncCredits, voidCredits } = await import("@/app/lib/void-run");
const { loadHistory } = await import("@/app/lib/log-view");
const { loadPaxHistory } = await import("@/app/lib/organizer-view");
const { reissueLink, signInPhone } = await import("@/app/lib/pax-session");
const { logActivity } = await import("@/app/log/actions");
const actions = await import("@/app/organizer/(signed-in)/attendance/actions");

const db = getDb();
const tag = randomUUID().slice(0, 8);
// 2055 has the calendar of 2027 (1.1 is a Friday), and no other test file uses it.
const SEASON = "ACR";
const AO = { north: "acr-north", south: "acr-south", outpost: "acr-outpost", blackOps: "acr-black-ops" } as const;
type Place = keyof typeof AO;
const ORG_ID: Record<Place, number> = { north: 962001, south: 962002, outpost: 962003, blackOps: 962004 };
const LINE = { post: `${SEASON}-post`, outpost: `${SEASON}-outpost`, q: `${SEASON}-q` };
const D = (day: string) => `2055-${day}`;
/** 8:05 pm Central, just after the nightly run starts. */
const evening = (day: string) => new Date(`${addDays(day, 1)}T02:05:00Z`);

type Role = "pax" | "q" | "co_q";
/** What F3 Nation holds: workout id to its place, day and who was there. */
type Workout = { at: Place; day: string; who: [string, Role][] };
let workouts: Record<number, Workout> = {};
const f3Ids = new Map<string, number>();
let nextPax = 0;

async function newPax(options: { linked?: boolean } = {}): Promise<string> {
  const id = `acr-${tag}-${nextPax++}`;
  f3Ids.set(id, 760000 + nextPax);
  await db.insert(pax).values({ id, name: `Fake ${id}`, f3UserId: options.linked === false ? null : f3Ids.get(id)! });
  return id;
}

function f3State(): FakeState {
  // A workout a day that nobody here was at, so the list is never empty.
  const quiet = Array.from({ length: 98 }, (_, i): [number, Workout] => [970000 + i, { at: "south", day: addDays(D("01-01"), i), who: [] }]);
  const all: Record<number, Workout> = { ...workouts, ...Object.fromEntries(quiet) };
  return {
    events: Object.entries(all).map(([id, w]) => ({
      id: Number(id), orgId: ORG_ID[w.at], aoName: `Fake AO ${w.at}`, name: "Fake beatdown", startDate: w.day, startTime: "0530",
      seriesId: 1, seriesException: null, isActive: true, isPrivate: false, paxCount: w.who.length, fngCount: 0, meta: null,
    })),
    attendance: Object.fromEntries(
      Object.entries(all).map(([id, w]) => [
        Number(id),
        w.who.map(([p, attendanceType], i) => ({
          id: i, userId: f3Ids.get(p)!, eventInstanceId: Number(id), isPlanned: false, meta: null, created: "2055-01-01T12:00:00Z",
          attendanceType, user: { id: f3Ids.get(p)!, f3Name: `Fake ${p}` },
        })),
      ]),
    ),
  };
}

const theSeason = async () => (await db.select().from(season).where(eq(season.id, SEASON)))[0];
/** The nightly run on `day`. */
async function night(day: string) {
  vi.setSystemTime(evening(day));
  return runAttendanceSync(db, await currentSeason(db));
}
const ran = async (day: string) => {
  const r = await night(day);
  expect(r).toMatchObject({ status: 200, body: { ran: true, failed: 0 } });
  return r.body as { credited: number; voided: number };
};
const setMode = (autopilot: "off" | "shadow" | "on") => db.update(season).set({ autopilot }).where(eq(season.id, SEASON));

/** Live credits as "line day place source", awards left out. */
async function live(paxId: string) {
  const rows = await db.select().from(ledgerEntry).where(and(eq(ledgerEntry.paxId, paxId), eq(ledgerEntry.kind, "credit"), notVoided));
  return rows
    .filter((r) => r.source !== "evaluator")
    .map((r) => [r.activityId!.replace(`${SEASON}-`, ""), r.activityDate.slice(5), Object.keys(AO).find((k) => AO[k as Place] === r.aoId), r.source].join(" "))
    .sort();
}
const awardsOf = async (paxId: string) =>
  (await db.select().from(ledgerEntry).where(and(eq(ledgerEntry.paxId, paxId), eq(ledgerEntry.source, "evaluator"), eq(ledgerEntry.kind, "credit"), notVoided)))
    .map((r) => r.activityId!.replace(`${SEASON}-`, "")).sort();
const total = async (paxId: string) => (await totals(db, SEASON, [paxId])).at(0)?.points ?? 0;
const rowCount = (paxId: string) => db.$count(ledgerEntry, eq(ledgerEntry.paxId, paxId));

const tap = (paxId: string, day: string, at: Place = "north", activityId: string = LINE.post) =>
  credit(db, { paxId, activityId, aoId: AO[at], day, source: "pax", actor: `pax:${paxId}`, requestId: randomUUID() });
async function mustTap(...args: Parameters<typeof tap>): Promise<string> {
  const r = await tap(...args);
  if (!r.ok) throw new Error(r.reason);
  return r.entry.id;
}
const settle = async (...[tx, e]: Parameters<typeof settleVoid>) => void (await settleVoid(tx, e));
const undo = async (paxId: string, entryId: string) =>
  expect(await voidEntry(db, { entryId, actor: `pax:${paxId}`, source: "pax", requestId: randomUUID(), onlyOwn: { paxId }, then: settle })).toMatchObject({ ok: true });
const orgVoid = async (entryId: string) =>
  expect(await voidEntry(db, { entryId, actor: "org:acr-organizer", source: "organizer", requestId: randomUUID(), then: settle })).toMatchObject({ ok: true });
const syncEntry = async (paxId: string, activityId = LINE.post) =>
  (await db.select().from(ledgerEntry).where(and(eq(ledgerEntry.paxId, paxId), eq(ledgerEntry.activityId, activityId), eq(ledgerEntry.source, "f3nation"), eq(ledgerEntry.kind, "credit"), notVoided)))[0];

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  Object.entries({ requestId: randomUUID(), ...fields }).forEach(([k, v]) => f.set(k, v));
  return f;
};
const preview = (from: string) => actions.previewCreditsAction(null, form({ seasonId: SEASON, from }));
const creditBack = (from: string) => actions.creditBackAction(null, form({ seasonId: SEASON, from }));
/** Every piece, as the page asks for them. */
async function everyPiece<T extends { ok: true; next: string | null }>(action: (from: string) => Promise<T | { ok: false; reason: string }>): Promise<T[]> {
  const out: T[] = [];
  for (let from: string | null = D("01-01"); from; ) {
    const r = await action(from);
    if (!r.ok) throw new Error(r.reason);
    out.push(r);
    from = (r).next;
  }
  return out;
}
const sum = (rows: number[]) => rows.reduce((a, b) => a + b, 0);

const keptKey = process.env.F3_NATION_API_KEY;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(evening(D("01-10")));
  process.env.F3_NATION_API_KEY = "fake-test-key-not-a-real-one";
  await loadScorecard(db, {
    id: SEASON, name: "Credit test", startsOn: D("01-01"), endsOn: D("03-31"), graceDays: 6, isPublic: false, ownDates: false,
    effectiveFrom: D("01-01"),
  }, readSeasonFile("tests/fixtures/season.json"));
  await db.update(ao).set({ inGauntlet: false });
  await db.insert(ao).values(
    (Object.keys(AO) as Place[]).map((k) => ({
      id: AO[k], name: `Fake ${k} ${tag}`, f3OrgId: ORG_ID[k], inGauntlet: k === "north" || k === "south",
      kind: k === "outpost" ? ("outpost" as const) : k === "blackOps" ? ("black_ops" as const) : ("regular" as const),
    })),
  );
});
afterAll(() => {
  vi.useRealTimers();
  if (keptKey === undefined) delete process.env.F3_NATION_API_KEY;
  else process.env.F3_NATION_API_KEY = keptKey;
});
beforeEach(async () => {
  workouts = {};
  // The workout list is read first in every run, so what it holds is fixed there.
  let fake = fakeF3(f3State());
  vi.stubGlobal("fetch", (...args: Parameters<typeof fake.fetch>) => {
    if (new URL(args[0] as string | URL).pathname === "/v1/event-instance") fake = fakeF3(f3State());
    return fake.fetch(...args);
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  await db.delete(eventAttendance);
  await db.delete(attendanceHold);
  // Credits an earlier test left live would be taken back by the first run here.
  await setMode("off");
  await voidCredits(db, await syncCredits(db, new Date(0)));
  await setMode("on");
  vi.setSystemTime(evening(D("01-10")));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(console.error).mockRestore();
  jar.clear();
});

describe("what a backblast credits", () => {
  it("credits a post for PAX, and the post and the Q for a Q and a co-Q", async () => {
    const [a, b, c] = [await newPax(), await newPax(), await newPax()];
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "pax"], [b, "q"], [c, "co_q"]] } };
    expect(await ran(D("01-08"))).toMatchObject({ mode: "on", credited: 5, voided: 0 });
    expect(await live(a)).toEqual(["post 01-08 north f3nation"]);
    expect(await live(b)).toEqual(["post 01-08 north f3nation", "q 01-08 north f3nation"]);
    expect(await live(c)).toEqual(await live(b));
    expect([await total(a), await total(b), await total(c)]).toEqual([1, 3, 3]);
    const [rule] = await db.select().from(activityRule).where(eq(activityRule.activityId, LINE.post));
    expect(await syncEntry(a)).toMatchObject({ actor: "system:attendance", eventInstanceId: 1, attempt: 0, seasonId: SEASON, ruleId: rule.id, points: rule.points });
    // The next night adds nothing.
    expect(await ran(D("01-09"))).toMatchObject({ credited: 0, voided: 0 });
    expect(await rowCount(b)).toBe(2);
  });

  it("pays an Outpost 3 in total, Q or not", async () => {
    const [a, b] = [await newPax(), await newPax()];
    workouts = { 1: { at: "outpost", day: D("01-08"), who: [[a, "pax"], [b, "q"]] } };
    await ran(D("01-08"));
    expect(await live(a)).toEqual(["outpost 01-08 outpost f3nation"]);
    expect(await live(b)).toEqual(["outpost 01-08 outpost f3nation"]);
    expect([await total(a), await total(b)]).toEqual([3, 3]);
  });

  it("credits the post at a Black Ops AO and leaves the Q to a tap", async () => {
    const a = await newPax();
    workouts = { 1: { at: "blackOps", day: D("01-08"), who: [[a, "q"]] } };
    await ran(D("01-08"));
    expect(await live(a)).toEqual(["post 01-08 blackOps f3nation"]);
    expect(await tap(a, D("01-08"), "blackOps", LINE.q)).toMatchObject({ ok: true });
    await ran(D("01-09"));
    expect(await total(a)).toBe(3);
  });

  it("two AOs in a day are two posts, and two workouts at one AO in a day are one", async () => {
    const a = await newPax();
    workouts = {
      1: { at: "north", day: D("01-08"), who: [[a, "pax"]] },
      2: { at: "south", day: D("01-08"), who: [[a, "pax"]] },
      3: { at: "north", day: D("01-08"), who: [[a, "q"]] },
    };
    await ran(D("01-08"));
    expect(await live(a)).toEqual(["post 01-08 north f3nation", "post 01-08 south f3nation", "q 01-08 north f3nation"]);
    // One of the two at North goes: the other still holds the post.
    delete workouts[1];
    expect(await ran(D("01-09"))).toMatchObject({ credited: 0, voided: 0 });
    delete workouts[3];
    expect(await ran(D("01-10"))).toMatchObject({ credited: 0, voided: 2 });
    expect(await live(a)).toEqual(["post 01-08 south f3nation"]);
  });

  it("credits nothing in shadow or off, for a hidden PAX, or for one nobody linked", async () => {
    const [a, hidden, loose] = [await newPax(), await newPax(), await newPax({ linked: false })];
    await db.update(pax).set({ status: "hidden" }).where(eq(pax.id, hidden));
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "pax"], [hidden, "pax"], [loose, "pax"]] } };
    await setMode("shadow");
    const shadow = await night(D("01-08"));
    expect(Object.keys(shadow.body)).toEqual(["ran", "mode", "workouts", "closed", "unknownAos", "rows", "added", "removed", "unlinked"]);
    expect(await creditAttendance(db, SEASON, syncRange(D("01-08")))).toEqual({ credited: 0, voided: 0, pax: [], failed: 0 });
    await setMode("off");
    expect(await night(D("01-08"))).toEqual({ status: 200, body: { ran: false, reason: "The attendance sync is off." } });
    expect(await rowCount(a)).toBe(0);
    await setMode("on");
    await ran(D("01-09"));
    expect([await rowCount(a), await rowCount(hidden), await rowCount(loose)]).toEqual([1, 0, 0]);
  });

  it("credits a PAX linked late for the last 14 days, and Credit back for the days before", async () => {
    const a = await newPax({ linked: false });
    workouts = { 1: { at: "north", day: D("01-02"), who: [[a, "pax"]] }, 2: { at: "north", day: D("01-20"), who: [[a, "pax"]] } };
    await ran(D("01-20"));
    expect(await live(a)).toEqual([]);
    await db.update(pax).set({ f3UserId: f3Ids.get(a)! }).where(eq(pax.id, a));
    await ran(D("01-21"));
    expect(await live(a)).toEqual(["post 01-20 north f3nation"]);
    await everyPiece(creditBack);
    expect(await live(a)).toEqual(["post 01-02 north f3nation", "post 01-20 north f3nation"]);
  });
});

describe("taps and the sync", () => {
  it("adds nothing after a tap", async () => {
    const a = await newPax();
    await mustTap(a, D("01-08"));
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "pax"]] } };
    expect(await ran(D("01-08"))).toMatchObject({ credited: 0 });
    expect(await live(a)).toEqual(["post 01-08 north pax"]);
  });

  it("answers a tap after the sync that the backblast already credited it", async () => {
    const a = await newPax();
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "pax"]] } };
    await ran(D("01-08"));
    expect(await tap(a, D("01-08"))).toEqual({ ok: false, reason: "Already credited from the backblast." });
    expect(await total(a)).toBe(1);
  });

  it.each(["tap", "sync"] as const)("counts once when both land together and the %s gets the lock first", async (first) => {
    const a = await newPax();
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "pax"]] } };
    await setMode("shadow");
    await night(D("01-08"));
    await setMode("on");
    const start = { tap: () => tap(a, D("01-08")), sync: () => creditAttendance(db, SEASON, syncRange(D("01-08"))) };
    const waiting = async (n: number) => {
      for (;;) {
        const { rows } = await db.execute<{ n: number }>(sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`);
        if (rows[0].n >= n) return;
      }
    };
    // This transaction holds the PAX's lock until both wait for it, in order.
    const both = await db.transaction(async (tx) => {
      await lockPax(tx, a);
      const one = start[first]();
      await waiting(1);
      const two = start[first === "tap" ? "sync" : "tap"]();
      await waiting(2);
      return { one, two };
    });
    const [one, two] = [await both.one, await both.two];
    if (first === "tap") {
      expect(one).toMatchObject({ ok: true });
      expect(two).toMatchObject({ credited: 0, failed: 0 });
    } else {
      expect(one).toMatchObject({ credited: 1, failed: 0 });
      expect(two).toEqual({ ok: false, reason: "Already credited from the backblast." });
    }
    expect(await total(a)).toBe(1);
  });
});

describe("what a person undid stays undone", () => {
  const onDay = async () => {
    const a = await newPax();
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "pax"]] } };
    return a;
  };

  it("(1) tap, undo: the sync adds nothing", async () => {
    const a = await onDay();
    await undo(a, await mustTap(a, D("01-08")));
    expect(await ran(D("01-08"))).toMatchObject({ credited: 0 });
    expect(await total(a)).toBe(0);
  });

  it("(2) tap, undo: Credit back adds nothing", async () => {
    const a = await onDay();
    await undo(a, await mustTap(a, D("01-08")));
    expect(sum((await everyPiece(preview)).map((p) => p.posts))).toBe(0);
    expect(sum((await everyPiece(creditBack)).map((p) => p.credited))).toBe(0);
    expect(await total(a)).toBe(0);
  });

  it("(3) tap, undo, log again: the sync adds nothing and the total counts it once", async () => {
    const a = await onDay();
    await undo(a, await mustTap(a, D("01-08")));
    await mustTap(a, D("01-08"));
    expect(await ran(D("01-08"))).toMatchObject({ credited: 0 });
    expect(await total(a)).toBe(1);
  });

  it("(4) log again, then undo again: the sync adds nothing", async () => {
    const a = await onDay();
    await undo(a, await mustTap(a, D("01-08")));
    await undo(a, await mustTap(a, D("01-08")));
    expect(await ran(D("01-08"))).toMatchObject({ credited: 0 });
    expect(await total(a)).toBe(0);
  });

  it("(5) taken off the backblast by the sync, then added back: credited again", async () => {
    const a = await onDay();
    await ran(D("01-08"));
    workouts[1].who = [];
    expect(await ran(D("01-09"))).toMatchObject({ voided: 1 });
    expect(await total(a)).toBe(0);
    workouts[1].who = [[a, "pax"]];
    expect(await ran(D("01-10"))).toMatchObject({ credited: 1 });
    expect(await total(a)).toBe(1);
    expect((await syncEntry(a)).attempt).toBe(1);
  });

  it("an organizer's void sticks, for a tap and for a sync credit, and the PAX can still log it", async () => {
    const [a, b] = [await newPax(), await newPax()];
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "pax"], [b, "pax"]] } };
    await orgVoid(await mustTap(a, D("01-08")));
    await ran(D("01-08"));
    await orgVoid((await syncEntry(b)).id);
    expect(await ran(D("01-09"))).toMatchObject({ credited: 0 });
    expect(sum((await everyPiece(creditBack)).map((p) => p.credited))).toBe(0);
    expect([await total(a), await total(b)]).toEqual([0, 0]);
    expect(await tap(b, D("01-08"))).toMatchObject({ ok: true });
    await ran(D("01-10"));
    expect(await total(b)).toBe(1);
  });

  it("an undone post still lets the Q through, because they are two lines", async () => {
    const a = await newPax();
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "q"]] } };
    await undo(a, await mustTap(a, D("01-08")));
    await ran(D("01-08"));
    expect(await live(a)).toEqual(["q 01-08 north f3nation"]);
  });
});

describe("a backblast that changes", () => {
  it("a removal takes back a sync credit and never a tap", async () => {
    const [a, b] = [await newPax(), await newPax()];
    await mustTap(a, D("01-08"));
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "pax"], [b, "q"]] } };
    await ran(D("01-08"));
    workouts[1].who = [];
    expect(await ran(D("01-09"))).toMatchObject({ voided: 2 });
    expect(await live(a)).toEqual(["post 01-08 north pax"]);
    expect(await live(b)).toEqual([]);
    expect(await total(b)).toBe(0);
  });

  it("a Q corrected to a PAX loses the Q and keeps the post", async () => {
    const a = await newPax();
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "q"]] } };
    await ran(D("01-08"));
    workouts[1].who = [[a, "pax"]];
    expect(await ran(D("01-09"))).toMatchObject({ credited: 0, voided: 1 });
    expect(await live(a)).toEqual(["post 01-08 north f3nation"]);
  });

  it("the 14-day edge: the 14th day can still be taken back, the 15th is final", async () => {
    const [a, b] = [await newPax(), await newPax()];
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "pax"]] }, 2: { at: "north", day: D("01-07"), who: [[b, "pax"]] } };
    await ran(D("01-08"));
    workouts[1].who = [];
    workouts[2].who = [];
    // On 1.21 the run covers 1.8 to 1.21.
    expect(await ran(D("01-21"))).toMatchObject({ voided: 1 });
    expect([await total(a), await total(b)]).toEqual([0, 1]);
    // Credit back reads the old day too, and still leaves it.
    await everyPiece(creditBack);
    expect(await total(b)).toBe(1);
  });

  it("a workout moved to another AO, or another day, and back moves its credit and never doubles it", async () => {
    const a = await newPax();
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "q"]] } };
    await ran(D("01-08"));
    workouts[1].at = "south";
    expect(await ran(D("01-09"))).toMatchObject({ credited: 2, voided: 2 });
    expect(await live(a)).toEqual(["post 01-08 south f3nation", "q 01-08 south f3nation"]);
    workouts[1].day = D("01-07");
    await ran(D("01-09"));
    expect(await live(a)).toEqual(["post 01-07 south f3nation", "q 01-07 south f3nation"]);
    workouts[1] = { at: "north", day: D("01-08"), who: [[a, "q"]] };
    await ran(D("01-10"));
    expect(await live(a)).toEqual(["post 01-08 north f3nation", "q 01-08 north f3nation"]);
    expect(await total(a)).toBe(3);
  });

  it("a workout moved after its credit is final is not credited a second time", async () => {
    const a = await newPax();
    workouts = { 1: { at: "north", day: D("01-02"), who: [[a, "pax"]] } };
    await ran(D("01-02"));
    workouts[1].at = "south";
    vi.setSystemTime(evening(D("01-25")));
    await everyPiece(creditBack);
    expect(await live(a)).toEqual(["post 01-02 north f3nation"]);
  });

  it("an AO changed to an Outpost does not pay the same day twice", async () => {
    const a = await newPax();
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "pax"]] } };
    await ran(D("01-08"));
    await db.update(ao).set({ kind: "outpost" }).where(eq(ao.id, AO.north));
    try {
      expect(await ran(D("01-09"))).toMatchObject({ credited: 0, voided: 0 });
      expect(await total(a)).toBe(1);
    } finally {
      await db.update(ao).set({ kind: "regular" }).where(eq(ao.id, AO.north));
    }
  });

  it("an unlinked PAX loses what the sync credited in the last 14 days", async () => {
    const a = await newPax();
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "pax"]] } };
    await ran(D("01-08"));
    expect(await actions.unlinkPaxAction(null, form({ paxId: a }))).toEqual({ ok: true });
    expect(await ran(D("01-09"))).toMatchObject({ voided: 1 });
    expect(await total(a)).toBe(0);
  });

  it("a held set of removals takes nothing back until an organizer accepts it", async () => {
    const crowd = await Promise.all(Array.from({ length: MAX_REMOVALS + 1 }, () => newPax()));
    const late = await newPax();
    workouts = { 1: { at: "north", day: D("01-08"), who: crowd.map((p) => [p, "pax"]) } };
    expect(await ran(D("01-08"))).toMatchObject({ credited: crowd.length });
    workouts = { 2: { at: "south", day: D("01-09"), who: [[late, "pax"]] } };
    expect(await night(D("01-09"))).toMatchObject({ status: 502, body: { ran: false } });
    expect(await total(crowd[0])).toBe(1);
    expect(await total(late)).toBe(0);
    const [held] = await db.select().from(attendanceHold);
    expect(await actions.acceptRemovalsAction(null, form({ fingerprint: held.fingerprint }))).toEqual({ ok: true });
    expect(await ran(D("01-09"))).toMatchObject({ credited: 1, voided: crowd.length });
    expect(await total(crowd[0])).toBe(0);
  });
});

describe("the season's edges, in Central time", () => {
  it("credits the first day and nothing before it", async () => {
    const a = await newPax();
    workouts = { 1: { at: "north", day: "2054-12-31", who: [[a, "pax"]] }, 2: { at: "north", day: D("01-01"), who: [[a, "pax"]] } };
    await ran(D("01-01"));
    expect(await live(a)).toEqual(["post 01-01 north f3nation"]);
  });

  it("credits the last day through the grace days, and nothing after the season or tomorrow", async () => {
    const a = await newPax();
    workouts = {
      1: { at: "north", day: D("03-31"), who: [[a, "pax"]] },
      2: { at: "north", day: D("04-01"), who: [[a, "pax"]] },
    };
    // 11:30 pm Central on 3.30 is already 3.31 in UTC.
    vi.setSystemTime(new Date("2055-03-31T04:30:00Z"));
    expect(localToday("America/Chicago")).toBe(D("03-30"));
    await runAttendanceSync(db, await currentSeason(db));
    expect(await live(a)).toEqual([]);
    // 4.6 is the last day of grace.
    await ran(D("04-06"));
    expect(await live(a)).toEqual(["post 03-31 north f3nation"]);
    vi.setSystemTime(evening(D("04-07")));
    expect((await currentSeason(db))?.id).not.toBe(SEASON);
  });
});

describe("awards", () => {
  const WEEK = ["01-04", "01-05", "01-06", "01-07", "01-08", "01-09"].map(D);

  it("a sync credit completes a 6 Pack, a removal takes it back, and a move inside the week leaves it", async () => {
    const a = await newPax();
    for (const day of WEEK.slice(0, 5)) await mustTap(a, day);
    workouts = { 1: { at: "north", day: WEEK[5], who: [[a, "pax"]] } };
    await ran(WEEK[5]);
    expect(await awardsOf(a)).toEqual(["six-pack"]);
    const paid = await rowCount(a);
    workouts[1].at = "blackOps";
    await ran(D("01-10"));
    expect(await awardsOf(a)).toEqual(["six-pack"]);
    expect(await rowCount(a)).toBe(paid + 2); // one void and one credit, and no award row
    workouts[1].who = [];
    await ran(D("01-10"));
    expect(await awardsOf(a)).toEqual([]);
    expect(await total(a)).toBe(5);
  });

  it("a sync credit completes a Gauntlet month, and a removal takes it back", async () => {
    const a = await newPax();
    await mustTap(a, D("01-05"), "north");
    workouts = { 1: { at: "south", day: D("01-08"), who: [[a, "pax"]] } };
    await ran(D("01-08"));
    expect(await awardsOf(a)).toEqual(["gauntlet"]);
    workouts[1].who = [];
    await ran(D("01-09"));
    expect(await awardsOf(a)).toEqual([]);
    // The nightly check of everyone agrees.
    expect(await evaluateAwards(db, a, SEASON)).toMatchObject({ paid: [], voided: [] });
  });
});

describe("a run that stops halfway", () => {
  it("leaves each PAX whole, reports it, and the next run finishes", async () => {
    const [a, b] = [await newPax(), await newPax()];
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "q"], [b, "q"]] } };
    // The database refuses a Q for one of them, after their post was written.
    await db.execute(sql.raw(`create function acr_refuse() returns trigger language plpgsql as $$ begin raise exception 'fake outage'; end $$`));
    await db.execute(sql.raw(`create trigger acr_refuse before insert on ledger_entry for each row when (new.pax_id = '${a}' and new.activity_id = '${LINE.q}') execute function acr_refuse()`));
    try {
      const r = await night(D("01-08"));
      expect(r).toMatchObject({ status: 500, body: { ran: true, credited: 2, failed: 1 } });
      expect(await live(a)).toEqual([]);
      expect(await total(b)).toBe(3);
      const [beat] = await db.select().from(heartbeat).where(eq(heartbeat.job, "attendance"));
      expect(beat.detail).toMatch(/Credits: 2 added, 0 taken back\. 1 PAX could not be credited\. The next run tries again\./);
    } finally {
      await db.execute(sql.raw("drop trigger acr_refuse on ledger_entry"));
      await db.execute(sql.raw("drop function acr_refuse()"));
    }
    expect(await ran(D("01-08"))).toMatchObject({ credited: 2 });
    expect([await total(a), await total(b)]).toEqual([3, 3]);
  });

  it("writes none of a PAX's credits when one of them was written before", async () => {
    const a = await newPax();
    const requestId = `f3:1:${a}:${LINE.q}:${AO.north}:${D("01-08")}:0`;
    await credit(db, { paxId: a, activityId: LINE.post, aoId: AO.south, day: D("01-07"), source: "pax", actor: `pax:${a}`, requestId });
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "q"]] } };
    expect(await night(D("01-08"))).toMatchObject({ status: 500, body: { credited: 0, failed: 1 } });
    expect(await live(a)).toEqual(["post 01-07 south pax"]);
  });
});

describe("Credit back", () => {
  it("splits the season into 14-day pieces, and a short tail joins the piece before it", () => {
    const s = { startsOn: D("01-01"), endsOn: D("03-31") };
    const of = (today: string) => creditPieces(s, D(today)).map((p) => `${p.from.slice(5)} ${p.to.slice(5)}`);
    expect(of("01-01")).toEqual(["01-01 01-01"]);
    expect(of("01-14")).toEqual(["01-01 01-14"]);
    expect(of("01-20")).toEqual(["01-01 01-20"]);
    expect(of("01-21")).toEqual(["01-01 01-14", "01-15 01-21"]);
    // The grace days add none: the last piece ends on the season's last day.
    expect(of("04-05").at(-1)).toBe("03-12 03-31");
    expect(creditPieces(s, "2054-12-31")).toEqual([]);
    // Every day once.
    const pieces = creditPieces(s, D("04-05"));
    pieces.slice(1).forEach((p, i) => expect(p.from).toBe(addDays(pieces[i].to, 1)));
  });

  it("previews without changing anything, in shadow, then adds what it said once", async () => {
    const [a, b] = [await newPax(), await newPax()];
    workouts = {
      1: { at: "north", day: D("01-02"), who: [[a, "q"], [b, "pax"]] },
      2: { at: "blackOps", day: D("02-03"), who: [[a, "pax"]] },
    };
    await setMode("shadow");
    vi.setSystemTime(evening(D("02-05")));
    const all = () => Promise.all([db.$count(ledgerEntry), db.$count(eventAttendance), db.$count(attendanceHold), db.select().from(heartbeat).orderBy(heartbeat.job)]);
    const before = await all();
    const pieces = await everyPiece(preview);
    expect(pieces).toHaveLength(3);
    expect([sum(pieces.map((p) => p.posts)), sum(pieces.map((p) => p.qs)), sum(pieces.map((p) => p.points))]).toEqual([3, 1, 5]);
    expect(new Set(pieces.flatMap((p) => p.pax))).toEqual(new Set([a, b]));
    expect(await all()).toEqual(before);

    expect(await creditBack(D("01-01"))).toEqual({ ok: false, reason: "The mode is not On. Reload the page." });
    expect(await all()).toEqual(before);
    await setMode("on");
    expect(sum((await everyPiece(creditBack)).map((p) => p.credited))).toBe(4);
    expect([await total(a), await total(b)]).toEqual([4, 1]);
    expect(sum((await everyPiece(creditBack)).map((p) => p.credited))).toBe(0);
    expect(sum((await everyPiece(preview)).map((p) => p.posts + p.qs))).toBe(0);
  });

  describe("with more than 10 removals", () => {
    const held = () => db.select().from(attendanceHold);
    const accept = async (fingerprint: string) => expect(await actions.acceptRemovalsAction(null, form({ fingerprint }))).toEqual({ ok: true });
    /** A workout each day with a crowd at it, credited that night, then deleted on F3 Nation. */
    const deleted = async (...days: string[]) => {
      const crowd = await Promise.all(Array.from({ length: MAX_REMOVALS + 1 }, () => newPax()));
      for (const [i, day] of days.entries()) {
        workouts[i + 1] = { at: "north", day: D(day), who: crowd.map((p) => [p, "pax"]) };
        await ran(D(day));
      }
      workouts = {};
      return crowd;
    };
    const REFUSED = { ok: false, reason: expect.stringMatching(/^11 attendance rows would be removed/) as string };

    it("a refused preview shows the removals and changes nothing else, and works once they are accepted", async () => {
      await deleted("01-20");
      await setMode("shadow");
      vi.setSystemTime(evening(D("02-20")));
      const all = () => Promise.all([db.select().from(ledgerEntry), db.select().from(eventAttendance), db.select().from(heartbeat)]);
      const before = await all();
      expect(await preview(D("01-15"))).toEqual(REFUSED);
      const [hold] = await held();
      expect(hold).toMatchObject({ rows: 11, workouts: [{ day: D("01-20"), rows: 11 }], acceptedAt: null });
      await accept(hold.fingerprint);
      // It counts them now, and the acceptance is still there for Credit back.
      expect(await preview(D("01-15"))).toMatchObject({ ok: true });
      expect(await held()).toMatchObject([{ fingerprint: hold.fingerprint, acceptedAt: expect.any(Date) as Date }]);
      expect(await all()).toEqual(before);
    });

    it("an acceptance for a later piece lasts through the pieces and the nightly run before it", async () => {
      await deleted("01-20");
      vi.setSystemTime(evening(D("02-20")));
      expect(await creditBack(D("01-15"))).toEqual(REFUSED);
      await accept((await held())[0].fingerprint);
      expect(await creditBack(D("01-01"))).toMatchObject({ ok: true });
      await ran(D("02-20"));
      expect(await held()).toHaveLength(1);
      await everyPiece(creditBack);
      expect(await held()).toEqual([]);
      expect(await db.$count(eventAttendance, sql`${eventAttendance.removedAt} is null`)).toBe(0);
    });

    it("an acceptance for the nightly run lasts through Credit back, which waits for its own", async () => {
      const crowd = await deleted("02-10", "02-18");
      expect(await night(D("02-19"))).toMatchObject({ status: 502 });
      const [nightly] = await held();
      expect(nightly.rows).toBe(22);
      await accept(nightly.fingerprint);
      expect(await creditBack(D("01-01"))).toMatchObject({ ok: true });
      // The piece with 2.10 finds half the set, which is not the set accepted.
      expect(await creditBack(D("01-29"))).toEqual(REFUSED);
      expect((await held()).map((h) => [h.rows, h.acceptedAt !== null]).sort()).toEqual([[11, false], [22, true]]);
      expect(await ran(D("02-19"))).toMatchObject({ voided: 22 });
      expect(await held()).toEqual([]);
      expect(await total(crowd[0])).toBe(0);
    });

    it("an acceptance for a piece lasts through a nightly run that finds more", async () => {
      await deleted("02-10", "02-18");
      vi.setSystemTime(evening(D("02-19")));
      expect(await creditBack(D("01-29"))).toEqual(REFUSED);
      await accept((await held())[0].fingerprint);
      expect(await night(D("02-19"))).toMatchObject({ status: 502 });
      expect((await held()).map((h) => [h.rows, h.acceptedAt !== null]).sort()).toEqual([[11, true], [22, false]]);
      expect(await creditBack(D("01-29"))).toMatchObject({ ok: true, voided: 11 });
      // What is left is another set, so neither hold can match any more.
      expect(await night(D("02-19"))).toMatchObject({ status: 502 });
      expect(await held()).toMatchObject([{ rows: 11, acceptedAt: null, workouts: [{ day: D("02-18") }] }]);
    });

    it("an acceptance does not cover the same PAX at the same workout on another day or at another AO", async () => {
      const crowd = await Promise.all(Array.from({ length: MAX_REMOVALS + 1 }, () => newPax()));
      workouts = { 1: { at: "north", day: D("01-20"), who: crowd.map((p) => [p, "pax"]) } };
      await setMode("shadow");
      await night(D("01-20"));
      workouts = {};
      vi.setSystemTime(evening(D("02-20")));
      expect(await preview(D("01-15"))).toEqual(REFUSED);
      await accept((await held())[0].fingerprint);
      await setMode("on");
      // The workout comes back, moved, is credited, and is deleted again.
      workouts = { 1: { at: "south", day: D("02-19"), who: crowd.map((p) => [p, "pax"]) } };
      expect(await ran(D("02-20"))).toMatchObject({ credited: 11 });
      workouts = {};
      expect(await night(D("02-21"))).toMatchObject({ status: 502 });
      expect(await live(crowd[0])).toContain("post 02-19 south f3nation");
      const waiting = (await held()).filter((h) => !h.acceptedAt);
      expect(waiting).toMatchObject([{ rows: 11, workouts: [{ day: D("02-19") }] }]);
      await accept(waiting[0].fingerprint);
      expect(await ran(D("02-21"))).toMatchObject({ voided: 11 });
    });

    it("a good run drops a hold from before the season, which no run covers", async () => {
      await db.insert(attendanceHold).values({ fingerprint: "0".repeat(64), rows: 11, workouts: [{ aoName: "Fake AO", day: "2054-11-30", rows: 11 }] });
      await ran(D("01-20"));
      expect(await held()).toEqual([]);
    });
  });

  it("the preview names each credit it would take back, so the pieces can be counted once", async () => {
    const a = await newPax();
    workouts = { 1: { at: "north", day: D("02-18"), who: [[a, "q"]] } };
    await ran(D("02-19"));
    await actions.unlinkPaxAction(null, form({ paxId: a }));
    vi.setSystemTime(evening(D("02-20")));
    const pieces = await everyPiece(preview);
    expect(pieces.length).toBeGreaterThan(1);
    expect(new Set(pieces.flatMap((p) => p.takenBack)).size).toBe(2);
    expect(sum((await everyPiece(creditBack)).map((p) => p.voided))).toBe(2);
  });

  it("says to try again when F3 Nation is down, and changes nothing", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(null, { status: 503 })));
    const reason = "F3 Nation is busy or down. Nothing was changed. Try again in a few minutes.";
    expect(await preview(D("01-01"))).toEqual({ ok: false, reason });
    expect(await creditBack(D("01-01"))).toEqual({ ok: false, reason });
  });

  it("refuses a day no piece starts on, another season, and a season that is off", async () => {
    expect(await preview(D("01-02"))).toEqual({ ok: false, reason: "Reload the page and try again." });
    expect(await actions.creditBackAction(null, form({ seasonId: "acr-none", from: D("01-01") }))).toEqual({ ok: false, reason: "That season is not running." });
    await setMode("off");
    expect(await preview(D("01-01"))).toMatchObject({ ok: false });
  });
});

describe("the switch to On", () => {
  const NOW = evening(D("01-20"));
  const DAY = 86_400_000;
  const turnOn = () => actions.setModeAction(null, form({ seasonId: SEASON, mode: "on" }));
  /** `days` is how many days, up to yesterday, had a good run. */
  const start = async (mode: "off" | "shadow", since: Date, run: Date | null, failed?: Date, days = SHADOW_DAYS) => {
    vi.setSystemTime(NOW);
    await db.update(season).set({ autopilot: mode, autopilotSince: since }).where(eq(season.id, SEASON));
    await db.delete(heartbeat);
    if (run) await db.insert(heartbeat).values({ job: "attendance", at: run, detail: "ok" });
    if (failed) await db.insert(heartbeat).values({ job: "attendance-failed", at: failed, detail: "no" });
    for (let i = 1; i <= days; i++) await db.insert(heartbeat).values({ job: `attendance-day:${addDays(localToday("America/Chicago"), -i)}` });
  };
  const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
  afterAll(() => db.delete(heartbeat));

  it.each([
    ["from Off", "off", 30 * 24, 1, undefined, /Pick Shadow first/],
    ["a minute short of 7 days", "shadow", SHADOW_DAYS * 24 - 1 / 60, 1, undefined, /^On opens Jan 20, .*after 7 days in Shadow/],
    ["with no run since the switch", "shadow", 8 * 24, 9 * 24, undefined, /good attendance run/],
    ["with a stale run", "shadow", 8 * 24, 27, undefined, /good attendance run/],
    ["with a failed run after the good one", "shadow", 8 * 24, 5, 1, /good attendance run/],
  ] as const)("is refused %s", async (_, mode, since, run, failed, reason) => {
    await start(mode, hoursAgo(since), hoursAgo(run), failed && hoursAgo(failed));
    expect(await turnOn()).toMatchObject({ ok: false, reason: expect.stringMatching(reason) as string });
    expect((await theSeason()).autopilot).toBe(mode);
  });

  it("counts Shadow from the season's first day when it was switched before", async () => {
    await start("shadow", new Date(Date.parse("2054-12-01T18:00:00Z")), new Date("2055-01-07T02:00:00Z"));
    vi.setSystemTime(evening(D("01-07")).getTime() - 20 * 3_600_000);
    expect(await turnOn()).toEqual({ ok: false, reason: "On opens Fri, Jan 8, after 7 days of the season in Shadow." });
  });

  it("needs a good run on 5 of the days since the switch, however many runs a day has", async () => {
    await start("shadow", new Date(NOW.getTime() - 8 * DAY), null, undefined, 0);
    // Good runs from before the switch are not counted.
    await db.insert(heartbeat).values(["01-08", "01-09", "01-10", "01-11"].map((d) => ({ job: `attendance-day:${D(d)}` })));
    const four = { ok: false, reason: `On needs a good run on ${GOOD_DAYS} different days in Shadow. So far: 4.` };
    /** A run on `day`, then the switch, with the run's time read off this test's clock. */
    const after = async (day: string, status = 200) => {
      expect((await night(D(day))).status).toBe(status);
      await db.update(heartbeat).set({ at: new Date() }).where(eq(heartbeat.job, "attendance"));
      return turnOn();
    };
    for (const day of ["01-16", "01-17", "01-18"]) await after(day);
    expect(await after("01-20")).toEqual(four);
    expect(await after("01-20")).toEqual(four);
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(null, { status: 503 })));
    expect(await after("01-21", 502)).toEqual(four);
    vi.stubGlobal("fetch", fakeF3(f3State()).fetch);
    expect(await after("01-21")).toEqual({ ok: true });
  });

  it("says that a stop is final when logging closes before 7 more days are up", async () => {
    const s = await theSeason();
    // 4.6 is the last day to log.
    expect(stopIsFinal(s, evening(D("03-30")))).toBe(false);
    expect(stopIsFinal(s, evening(D("03-31")))).toBe(true);
    const never = "On cannot open this season: its last day to log, Tue, Apr 6, comes before 7 days in Shadow are up.";
    await start("shadow", evening(D("03-31")), null);
    vi.setSystemTime(evening(D("04-02")));
    expect(await turnOn()).toEqual({ ok: false, reason: never });
    await setMode("off");
    expect(await turnOn()).toEqual({ ok: false, reason: never });
  });

  it("opens after 7 days with a good run, stays on through a second save, and stops at once", async () => {
    await start("shadow", new Date(NOW.getTime() - SHADOW_DAYS * DAY), hoursAgo(1));
    const a = await newPax();
    expect(await turnOn()).toEqual({ ok: true });
    const { autopilotSince } = await theSeason();
    expect(await turnOn()).toEqual({ ok: true });
    expect((await theSeason()).autopilotSince).toEqual(autopilotSince);
    workouts = { 1: { at: "north", day: D("01-19"), who: [[a, "pax"]] } };
    await ran(D("01-20"));
    expect(await actions.setModeAction(null, form({ seasonId: SEASON, mode: "off" }))).toEqual({ ok: true });
    workouts[1].who = [];
    expect((await night(D("01-21"))).body).toMatchObject({ ran: false });
    expect(await total(a)).toBe(1); // credits stay
    expect(await turnOn()).toMatchObject({ ok: false });
  });
});

describe("void:run", () => {
  it("takes only a time with an offset, and only the sync's actor", () => {
    const at = (...args: string[]) => () => sinceOf(args);
    expect(sinceOf(["--actor", "system:attendance", "--since", "2027-01-08T20:00:00-06:00"]).toISOString()).toBe("2027-01-09T02:00:00.000Z");
    expect(at("--actor", "system:attendance", "--since", "2027-01-08T20:00:00")).toThrow(/an offset/);
    expect(at("--actor", "system:attendance")).toThrow(/an offset/);
    expect(at("--actor", "pax:x", "--since", "2027-01-08T20:00:00Z")).toThrow(/must be system:attendance/);
    expect(at("--since", "2027-01-08T20:00:00Z")).toThrow(/must be system:attendance/);
    expect(at("--all", "yes")).toThrow(/Unknown option/);
    expect(at("--actor", "system:attendance", "--since", "2027-02-30T20:00:00-06:00")).toThrow(/2027-02-30 is not a real date/);
  });

  it("is refused by a season that is On and not finished, and not by one that is", async () => {
    const other = async (startsOn: string, endsOn: string) => {
      await db.insert(season).values({ ...(await theSeason()), id: "ACR-other", name: "Fake other season", startsOn, endsOn, autopilot: "on" });
      return syncCredits(db, new Date(0)).finally(() => db.delete(season).where(eq(season.id, "ACR-other")));
    };
    await setMode("off");
    expect(await other("2054-01-01", "2054-03-31")).toEqual([]);
    await expect(other("2056-01-01", "2056-03-31")).rejects.toThrow(/Fake other season is On/);
    // Its last day to log is today, so tonight's run still credits.
    await expect(other("2054-10-01", "2055-01-04")).rejects.toThrow(/is On/);
  });

  it("voids the sync's credits since then with their awards, leaves taps and older ones, and a good run credits again", async () => {
    const [a, b] = [await newPax(), await newPax()];
    workouts = { 1: { at: "north", day: D("01-05"), who: [[b, "pax"]] } };
    await ran(D("01-05"));
    const { rows: [{ at }] } = await db.execute<{ at: string }>(sql`select clock_timestamp()::text as at`);
    const since = new Date(at);
    await mustTap(a, D("01-05"), "north");
    workouts[2] = { at: "south", day: D("01-08"), who: [[a, "pax"], [b, "pax"]] };
    await ran(D("01-08"));
    expect([await awardsOf(a), await awardsOf(b)]).toEqual([["gauntlet"], ["gauntlet"]]);

    await expect(syncCredits(db, since)).rejects.toThrow(/is On/);
    await setMode("off");
    const rows = await syncCredits(db, since);
    expect(rows.map((r) => r.paxId).sort()).toEqual([a, b].sort());
    expect(await voidCredits(db, rows)).toBe(2);
    expect(await live(a)).toEqual(["post 01-05 north pax"]);
    expect(await live(b)).toEqual(["post 01-05 north f3nation"]);
    expect([await total(a), await total(b)]).toEqual([1, 1]);
    expect(await syncCredits(db, since)).toEqual([]);
    expect(await voidCredits(db, rows)).toBe(0);

    await setMode("on");
    expect(await ran(D("01-09"))).toMatchObject({ credited: 2 });
    expect([await awardsOf(a), await awardsOf(b)]).toEqual([["gauntlet"], ["gauntlet"]]);
  });
});

describe("where it shows", () => {
  it("PAX and organizers read that the backblast credited it, and that the sync took it back", async () => {
    const a = await newPax();
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "pax"]] } };
    await ran(D("01-08"));
    const mine = async () => (await loadHistory(db, a))!.rows[0];
    expect(await mine()).toMatchObject({ source: "f3nation", voidedBy: null, canUndo: false });
    expect((await loadPaxHistory(db, a, SEASON))[0]).toMatchObject({ who: "the backblast sync", canVoid: true });
    workouts[1].who = [];
    await ran(D("01-09"));
    expect(await mine()).toMatchObject({ voidedBy: "the backblast sync" });
  });

  it("the log page's own tap is refused with the same words", async () => {
    const a = await newPax();
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "pax"]] } };
    await ran(D("01-08"));
    await reissueLink(db, a, "test");
    await signInPhone(db, a);
    const result = await logActivity(null, form({ activityId: LINE.post, aoId: AO.north, day: D("01-08"), viewDay: D("01-08") }));
    expect(result).toEqual({ ok: false, reason: "Already credited from the backblast." });
  });

  it("Run it now says what it credited", async () => {
    const a = await newPax();
    workouts = { 1: { at: "north", day: D("01-08"), who: [[a, "pax"]] } };
    vi.setSystemTime(evening(D("01-08")));
    expect(await actions.runSyncAction(null, form({}))).toMatchObject({ ok: true, credits: "Credits: 1 added, 0 taken back." });
  });
});

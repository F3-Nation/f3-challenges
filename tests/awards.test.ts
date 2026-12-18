import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { loadScorecard } from "@/db/scorecard-load";
import { ao, ledgerEntry, pax, season } from "@/db/schema";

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
// The organizer's sign-in has its own tests in organizer.test.ts.
vi.mock("@/app/lib/auth", () => ({ requireOrganizer: () => Promise.resolve({ actor: "org:awd-organizer", name: "Fake Organizer" }) }));

const { logActivity, undoEntry } = await import("@/app/log/actions");
const organizer = await import("@/app/organizer/(signed-in)/actions");
const { GET: cron } = await import("@/app/api/cron/attendance/route");
const { reissueLink, signInPhone } = await import("@/app/lib/pax-session");
const { credit, notVoided, totals } = await import("@/app/lib/ledger");
const awards = await import("@/app/lib/awards");
const { aosThisMonth, awardProgress, daysThisWeek, evaluateAwards, gauntletMonths, gauntletWaiting, GAUNTLET_LIST_RULE, modifiedGauntlet, sixPacks } =
  awards;

const db = getDb();
const tag = randomUUID().slice(0, 8);
// 2038 has the same calendar as 2027: 1.1 is a Friday and 1.4 to 1.9 is the
// first full Monday to Saturday week. Far from every other test file's season,
// so this is the current season at NOW.
const SEASON = "AWD";
const NOW = new Date("2038-04-02T18:00:00Z");
const ORG = "org:awd-organizer";
const POST = `${SEASON}-post`;
const DR = `${SEASON}-dr`;
const SIX = `${SEASON}-six-pack`;
const GAUNTLET = `${SEASON}-gauntlet`;
const MODIFIED = `${SEASON}-gauntlet-modified`;
const LIST = ["awd-ao-1", "awd-ao-2", "awd-ao-3"];
const OFF_LIST = "awd-ao-x";
const [A1, A2, A3] = LIST;
const WEEK_1 = ["2038-01-04", "2038-01-05", "2038-01-06", "2038-01-07", "2038-01-08", "2038-01-09"];
const WEEK_2 = ["2038-01-11", "2038-01-12", "2038-01-13", "2038-01-14", "2038-01-15", "2038-01-16"];
const WEEK_3 = ["2038-01-18", "2038-01-19", "2038-01-20", "2038-01-21", "2038-01-22", "2038-01-23"];

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  Object.entries(fields).forEach(([k, v]) => f.set(k, v));
  return f;
};

function must<T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> {
  expect(r).toMatchObject({ ok: true });
  return r as Extract<T, { ok: true }>;
}

let paxCount = 0;
async function newPax() {
  const id = `awd-${tag}-${paxCount++}`;
  await db.insert(pax).values({ id, name: `Fake Awards ${tag} ${paxCount}` });
  return id;
}

/** A post, logged by an organizer so any season date works. */
const post = async (paxId: string, day: string, aoId = A1) =>
  must(await credit(db, { paxId, activityId: POST, aoId, day, source: "organizer", actor: ORG, requestId: randomUUID() }, NOW)).entry;
const posts = async (paxId: string, days: string[], aoId = A1) => {
  for (const day of days) await post(paxId, day, aoId);
};
/** An award an organizer gives by hand, from the PAX page. */
const byHand = async (paxId: string, activityId: string, day: string) =>
  must(await organizer.logForPaxAction(null, form({ paxId, activityId, aoId: "", day, amount: "", requestId: randomUUID() })));
const evaluate = (paxId: string) => evaluateAwards(db, paxId, SEASON, NOW);

const liveCredits = (paxId: string, activityId: string) =>
  db
    .select()
    .from(ledgerEntry)
    .where(and(eq(ledgerEntry.paxId, paxId), eq(ledgerEntry.activityId, activityId), eq(ledgerEntry.kind, "credit"), notVoided))
    .orderBy(ledgerEntry.activityDate);
const total = async (paxId: string) => (await totals(db, SEASON, [paxId])).at(0)?.points ?? 0;
const voidOf = async (entryId: string) => (await db.select().from(ledgerEntry).where(eq(ledgerEntry.voidsId, entryId)))[0];

async function signedIn() {
  const id = await newPax();
  await reissueLink(db, id, "test");
  await signInPhone(db, id);
  return id;
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await loadScorecard(db, {
    id: SEASON, name: "Awards test", startsOn: "2038-01-01", endsOn: "2038-03-31", backfillDays: 7,
    isPublic: false, ownDates: false, effectiveFrom: "2038-01-01",
  });
  // The Gauntlet list is every AO marked, in the whole database. Other files'
  // AOs come off it, so the list here is exactly these three.
  await db.update(ao).set({ inGauntlet: false });
  await db.insert(ao).values([
    ...LIST.map((id, i) => ({ id, name: `Fake Awards AO ${i + 1} ${tag}`, inGauntlet: true })),
    { id: OFF_LIST, name: `Fake Awards AO off the list ${tag}` },
  ]);
});

afterEach(() => {
  vi.setSystemTime(NOW);
  jar.clear();
});

describe("the pure rules, on the 2027 calendar", () => {
  const at = (days: string[], aoId: string | null = "a") => days.map((day) => ({ day, aoId }));
  const WEEK = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09"];

  it("the week of 1.4 to 1.9 is a 6 Pack, dated the Saturday", () => {
    expect(sixPacks(at(WEEK))).toEqual(["2027-01-09"]);
    expect(daysThisWeek(at(WEEK.slice(0, 4)), "2027-01-07")).toBe(4);
  });

  it("a Sunday never counts, before or after the week", () => {
    expect(sixPacks(at([...WEEK.slice(0, 5), "2027-01-10"]))).toEqual([]);
    expect(sixPacks(at(["2027-01-03", ...WEEK.slice(1)]))).toEqual([]);
    expect(daysThisWeek(at(["2027-01-10"]), "2027-01-10")).toBe(0);
  });

  it("two posts in one day are one day", () => {
    expect(sixPacks([...at(WEEK.slice(0, 5)), { day: "2027-01-08", aoId: "b" }])).toEqual([]);
  });

  it("an empty Gauntlet list gives no award", () => {
    expect(gauntletMonths(at(WEEK), [])).toEqual([]);
    expect(modifiedGauntlet(at(WEEK), [])).toBeNull();
    expect(aosThisMonth(at(WEEK), [], "2027-01-09")).toBe(0);
  });

  it("a Gauntlet month is complete on the day its last AO got a post; the Modified spans months", () => {
    const rows = [...at(["2027-01-05", "2027-01-20"], "a"), ...at(["2027-01-12"], "b"), ...at(["2027-02-02"], "c")];
    expect(gauntletMonths(rows, ["a", "b"])).toEqual([{ month: "2027-01", day: "2027-01-12" }]);
    expect(gauntletMonths(rows, ["a", "b", "c"])).toEqual([]);
    expect(modifiedGauntlet(rows, ["a", "b", "c"])).toBe("2027-02-02");
    expect(aosThisMonth(rows, ["a", "b", "c"], "2027-01-31")).toBe(2);
  });
});

describe("6 Pack", () => {
  it("pays the week of 1.4 to 1.9 once, dated the Saturday, from the evaluator", async () => {
    const me = await newPax();
    await posts(me, WEEK_1);
    const first = await evaluate(me);
    expect(first.paid).toHaveLength(1);
    expect(first.paid[0]).toMatchObject({ activityId: SIX, activityDate: "2038-01-09", source: "evaluator", actor: "system:awards", points: 5 });
    expect(await total(me)).toBe(6 + 5);
    expect((await evaluate(me)).paid).toHaveLength(0);
    expect(await liveCredits(me, SIX)).toHaveLength(1);
  });

  it("does not count a Sunday", async () => {
    const me = await newPax();
    await posts(me, [...WEEK_1.slice(0, 5), "2038-01-10"]);
    await evaluate(me);
    expect(await liveCredits(me, SIX)).toHaveLength(0);
    await post(me, "2038-01-09");
    await evaluate(me);
    expect((await liveCredits(me, SIX)).map((r) => r.activityDate)).toEqual(["2038-01-09"]);
  });

  it("counts two posts in one day as one day", async () => {
    const me = await newPax();
    await posts(me, WEEK_1.slice(0, 5));
    await post(me, "2038-01-08", A2);
    await evaluate(me);
    expect(await liveCredits(me, SIX)).toHaveLength(0);
  });

  it("counts a DR post as a day", async () => {
    const me = await newPax();
    await posts(me, WEEK_1.slice(0, 5));
    must(await credit(db, { paxId: me, activityId: DR, day: "2038-01-09", note: "Fake town", source: "organizer", actor: ORG, requestId: randomUUID() }, NOW));
    await evaluate(me);
    expect((await liveCredits(me, SIX)).map((r) => r.activityDate)).toEqual(["2038-01-09"]);
  });

  it("refuses a third 6 Pack in the season", async () => {
    const me = await newPax();
    await posts(me, [...WEEK_1, ...WEEK_2, ...WEEK_3]);
    expect((await evaluate(me)).paid).toHaveLength(2);
    expect((await liveCredits(me, SIX)).map((r) => r.activityDate)).toEqual(["2038-01-09", "2038-01-16"]);
    expect((await evaluate(me)).paid).toHaveLength(0);
  });

  it("does not pay on top of one given by hand for the same week", async () => {
    const me = await newPax();
    await byHand(me, SIX, "2038-01-09");
    await posts(me, WEEK_1);
    await evaluate(me);
    const live = await liveCredits(me, SIX);
    expect(live).toHaveLength(1);
    expect(live[0].source).toBe("organizer");
    expect(await total(me)).toBe(6 + 5);
  });

  it("takes its 6 Pack back in the same transaction when the PAX undoes a post the week used, and pays it again on a new log", async () => {
    vi.setSystemTime(new Date("2038-01-09T18:00:00Z"));
    const me = await signedIn();
    const VIEW = "2038-01-09";
    const logged = [];
    for (const day of WEEK_1)
      logged.push(must(await logActivity(null, form({ activityId: POST, aoId: A1, day, requestId: randomUUID(), viewDay: VIEW }))));
    const ids = logged.map((r) => r.entryId);
    expect(logged[4].awards).toBeUndefined();
    expect(logged[5]).toMatchObject({ awards: "Award: 6 Pack, all 6 days in a week, +5.", total: 11 });
    const [award] = await liveCredits(me, SIX);

    expect(must(await undoEntry(null, form({ entryId: ids[2], requestId: randomUUID(), viewDay: VIEW }))).total).toBe(5);
    expect(await voidOf(award.id)).toMatchObject({ source: "evaluator", note: "A post this 6 Pack used was undone." });
    expect(await liveCredits(me, SIX)).toHaveLength(0);

    must(await logActivity(null, form({ activityId: POST, aoId: A2, day: WEEK_1[2], requestId: randomUUID(), viewDay: VIEW })));
    const again = await liveCredits(me, SIX);
    expect(again).toHaveLength(1);
    expect(again[0].attempt).toBe(1);
    expect(await total(me)).toBe(11);
  });

  it("never voids a 6 Pack given by hand, even when a post in its week is undone", async () => {
    const me = await newPax();
    await byHand(me, SIX, "2038-01-09");
    const made = await Promise.all(WEEK_1.map((day) => post(me, day)));
    must(await organizer.voidAction(null, form({ entryId: made[3].id, reason: "Fake wrong day", requestId: randomUUID() })));
    const live = await liveCredits(me, SIX);
    expect(live).toHaveLength(1);
    expect(live[0].source).toBe("organizer");
  });

  it("never pays again a 6 Pack an organizer voided, and still pays another full week", async () => {
    const me = await newPax();
    await posts(me, WEEK_1);
    const [paid] = (await evaluate(me)).paid;
    must(await organizer.voidAction(null, form({ entryId: paid.id, reason: "Fake not earned", requestId: randomUUID() })));
    expect(await liveCredits(me, SIX)).toHaveLength(0);
    expect((await evaluate(me)).paid).toHaveLength(0);
    await posts(me, WEEK_2);
    await evaluate(me);
    expect((await liveCredits(me, SIX)).map((r) => r.activityDate)).toEqual(["2038-01-16"]);
  });
});

describe("Gauntlet and Modified Gauntlet", () => {
  it("Gauntlet first: a full month pays the Gauntlet on the completing day, and the Modified is never paid on top", async () => {
    const me = await newPax();
    await post(me, "2038-01-05", A1);
    await post(me, "2038-01-12", A2);
    await post(me, "2038-01-20", A3);
    const changes = await evaluate(me);
    expect(changes.paid.map((r) => [r.activityId, r.activityDate])).toEqual([[GAUNTLET, "2038-01-20"]]);
    expect(await liveCredits(me, MODIFIED)).toHaveLength(0);
    await post(me, "2038-02-03", A1);
    expect((await evaluate(me)).paid).toHaveLength(0);
    expect(await total(me)).toBe(4 + 10);
  });

  it("Modified first: it is paid, then voided when a Gauntlet month lands", async () => {
    const me = await newPax();
    await post(me, "2038-01-05", A1);
    await post(me, "2038-01-12", A2);
    await post(me, "2038-02-02", A3);
    const first = await evaluate(me);
    expect(first.paid.map((r) => [r.activityId, r.activityDate])).toEqual([[MODIFIED, "2038-02-02"]]);
    const [modified] = await liveCredits(me, MODIFIED);

    await post(me, "2038-03-01", A1);
    await post(me, "2038-03-02", A2);
    await post(me, "2038-03-03", A3);
    const second = await evaluate(me);
    expect(second.paid.map((r) => [r.activityId, r.activityDate])).toEqual([[GAUNTLET, "2038-03-03"]]);
    expect(second.voided.map((r) => r.id)).toEqual([modified.id]);
    expect(await voidOf(modified.id)).toMatchObject({ source: "evaluator", note: "Replaced by the Gauntlet." });
    expect(await total(me)).toBe(6 + 10);
  });

  it("pays the Modified again when an undo breaks the Gauntlet month it replaced", async () => {
    const me = await newPax();
    await post(me, "2038-01-05", A1);
    await post(me, "2038-01-12", A2);
    await post(me, "2038-02-02", A3);
    await evaluate(me);
    const march = [await post(me, "2038-03-01", A1), await post(me, "2038-03-02", A2), await post(me, "2038-03-03", A3)];
    await evaluate(me);
    must(await organizer.voidAction(null, form({ entryId: march[1].id, reason: "Fake wrong AO", requestId: randomUUID() })));
    expect(await liveCredits(me, GAUNTLET)).toHaveLength(0);
    expect((await liveCredits(me, MODIFIED)).map((r) => r.activityDate)).toEqual(["2038-02-02"]);
  });

  it("does not pay either on top of a Gauntlet given by hand, and voids its own Modified when one is given", async () => {
    const me = await newPax();
    await post(me, "2038-01-05", A1);
    await post(me, "2038-01-12", A2);
    await post(me, "2038-02-02", A3);
    await evaluate(me);
    const [modified] = await liveCredits(me, MODIFIED);
    await byHand(me, GAUNTLET, "2038-02-10");
    expect(await voidOf(modified.id)).toMatchObject({ source: "evaluator", note: "Replaced by the Gauntlet." });
    await posts(me, ["2038-03-01"], A1);
    await posts(me, ["2038-03-02"], A2);
    await posts(me, ["2038-03-03"], A3);
    await evaluate(me);
    expect((await liveCredits(me, GAUNTLET)).map((r) => r.source)).toEqual(["organizer"]);
    expect(await liveCredits(me, MODIFIED)).toHaveLength(0);
  });

  it("never voids a Gauntlet given by hand, even when a post in its month is undone", async () => {
    const me = await newPax();
    await byHand(me, GAUNTLET, "2038-01-20");
    const jan = [await post(me, "2038-01-05", A1), await post(me, "2038-01-12", A2), await post(me, "2038-01-20", A3)];
    must(await organizer.voidAction(null, form({ entryId: jan[1].id, reason: "Fake wrong AO", requestId: randomUUID() })));
    expect((await liveCredits(me, GAUNTLET)).map((r) => r.source)).toEqual(["organizer"]);
  });

  it("holds the Gauntlet when a Modified was given by hand, never voids that Modified, and pays once an organizer voids it", async () => {
    const me = await newPax();
    await byHand(me, MODIFIED, "2038-02-15");
    const [modified] = await liveCredits(me, MODIFIED);
    await post(me, "2038-03-01", A1);
    await post(me, "2038-03-02", A2);
    await post(me, "2038-03-03", A3);
    const changes = await evaluate(me);
    expect(changes).toMatchObject({ paid: [], voided: [], held: 1 });
    expect(await gauntletWaiting(db, me, SEASON)).toEqual({ month: "2038-03" });
    expect((await liveCredits(me, MODIFIED)).map((r) => r.id)).toEqual([modified.id]);

    must(await organizer.voidAction(null, form({ entryId: modified.id, reason: "Fake swap for the Gauntlet", requestId: randomUUID() })));
    expect((await liveCredits(me, GAUNTLET)).map((r) => [r.source, r.activityDate])).toEqual([["evaluator", "2038-03-03"]]);
    expect(await liveCredits(me, MODIFIED)).toHaveLength(0);
    expect(await gauntletWaiting(db, me, SEASON)).toBeNull();
    expect(await total(me)).toBe(3 + 10);
  });

  it("never pays again a Gauntlet an organizer voided", async () => {
    const me = await newPax();
    await post(me, "2038-01-05", A1);
    await post(me, "2038-01-06", A2);
    await post(me, "2038-01-07", A3);
    const [paid] = (await evaluate(me)).paid;
    must(await organizer.voidAction(null, form({ entryId: paid.id, reason: "Fake not earned", requestId: randomUUID() })));
    await post(me, "2038-02-01", A1);
    await post(me, "2038-02-02", A2);
    await post(me, "2038-02-03", A3);
    await evaluate(me);
    expect(await liveCredits(me, GAUNTLET)).toHaveLength(0);
  });

  it("does not take a Gauntlet back for an undone post at an AO off the list", async () => {
    const me = await newPax();
    await post(me, "2038-01-05", A1);
    await post(me, "2038-01-06", A2);
    await post(me, "2038-01-07", A3);
    const elsewhere = await post(me, "2038-01-08", OFF_LIST);
    await evaluate(me);
    must(await organizer.voidAction(null, form({ entryId: elsewhere.id, reason: "Fake wrong AO", requestId: randomUUID() })));
    expect(await liveCredits(me, GAUNTLET)).toHaveLength(1);
  });

  it("does not take a Gauntlet back when the list grows, because no undo took a post it used", async () => {
    const me = await newPax();
    await post(me, "2038-01-05", A1);
    await post(me, "2038-01-06", A2);
    await post(me, "2038-01-07", A3);
    await evaluate(me);
    await db.update(ao).set({ inGauntlet: true }).where(eq(ao.id, OFF_LIST));
    try {
      expect(await evaluate(me)).toMatchObject({ paid: [], voided: [] });
      expect(await liveCredits(me, GAUNTLET)).toHaveLength(1);
    } finally {
      await db.update(ao).set({ inGauntlet: false }).where(eq(ao.id, OFF_LIST));
    }
  });

  it("gives nothing while the list is empty", async () => {
    const me = await newPax();
    await post(me, "2038-01-05", A1);
    await post(me, "2038-01-06", A2);
    await post(me, "2038-01-07", A3);
    await db.update(ao).set({ inGauntlet: false }).where(inArray(ao.id, LIST));
    try {
      expect(await evaluate(me)).toMatchObject({ paid: [], voided: [] });
      expect((await awardProgress(db, me, SEASON, "2038-01-07")).month).toEqual({ aos: 0, of: 0 });
    } finally {
      await db.update(ao).set({ inGauntlet: true }).where(inArray(ao.id, LIST));
    }
    expect((await evaluate(me)).paid.map((r) => r.activityId)).toEqual([GAUNTLET]);
  });
});

describe("/me progress", () => {
  it("counts days this week and Gauntlet AOs this month", async () => {
    const me = await newPax();
    await posts(me, WEEK_2.slice(0, 4));
    await post(me, "2038-01-12", A2);
    expect(await awardProgress(db, me, SEASON, "2038-01-15")).toEqual({ week: 4, month: { aos: 2, of: 3 } });
  });
});

describe("the Gauntlet list changes on the first of a month only, Central time", () => {
  const save = (inGauntlet: boolean, name = `Fake Awards AO off the list ${tag}`) =>
    organizer.updateAoAction(null, form({ aoId: OFF_LIST, name, kind: "regular", active: "on", ...(inGauntlet ? { inGauntlet: "on" } : {}) }));
  const listed = async () => (await db.select({ on: ao.inGauntlet }).from(ao).where(eq(ao.id, OFF_LIST)))[0].on;

  it.each([
    ["11:30 pm Central on 1.31", "2038-02-01T05:30:00Z", false],
    ["12:30 am Central on 2.1", "2038-02-01T06:30:00Z", true],
    ["11:30 pm Central on 2.1", "2038-02-02T05:30:00Z", true],
    ["12:30 am Central on 2.2", "2038-02-02T06:30:00Z", false],
    ["before the season opens", "2037-12-20T18:00:00Z", true],
  ])("at %s: allowed is %s", async (_when, at, allowed) => {
    vi.setSystemTime(new Date(at));
    expect(await save(true)).toEqual(allowed ? { ok: true } : { ok: false, reason: GAUNTLET_LIST_RULE });
    expect(await listed()).toBe(allowed);
    if (allowed) must(await save(false));
  });

  it("still saves a rename on any day when the box does not change", async () => {
    vi.setSystemTime(new Date("2038-02-10T18:00:00Z"));
    expect(await save(false, `Fake Awards AO renamed ${tag}`)).toEqual({ ok: true });
    expect((await db.select({ name: ao.name }).from(ao).where(eq(ao.id, OFF_LIST)))[0].name).toBe(`Fake Awards AO renamed ${tag}`);
    expect(await save(false)).toEqual({ ok: true });
  });

  it("refuses a new AO on the list mid-month, and adds one off the list", async () => {
    vi.setSystemTime(new Date("2038-02-10T18:00:00Z"));
    expect(await organizer.addAoAction(null, form({ name: `Fake Awards new ${tag}`, kind: "regular", inGauntlet: "on" }))).toEqual({
      ok: false,
      reason: GAUNTLET_LIST_RULE,
    });
    must(await organizer.addAoAction(null, form({ name: `Fake Awards new ${tag}`, kind: "regular" })));
  });
});

describe("the daily cron route", () => {
  const SECRET = "test-cron-secret-awards-0123456789";
  const call = () =>
    cron(new Request("http://localhost/api/cron/attendance", { headers: { authorization: `Bearer ${SECRET}` } }));

  it("works out awards for everyone with the sync off, and a second run pays nothing new", async () => {
    const kept = process.env.CRON_SECRET;
    process.env.CRON_SECRET = SECRET;
    try {
      const [one, two] = [await newPax(), await newPax()];
      await posts(one, WEEK_1);
      await posts(two, WEEK_2, A2);
      expect((await db.select({ mode: season.autopilot }).from(season).where(eq(season.id, SEASON)))[0].mode).toBe("off");

      const first = await call();
      expect(first.status).toBe(200);
      const body = (await first.json()) as { ran: boolean; awards: { paid: number; failed: number; pax: number } };
      expect(body).toMatchObject({ ran: false, reason: "The attendance sync is off.", awards: { failed: 0 } });
      expect(body.awards.paid).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(body)).not.toMatch(/Fake/);
      expect((await liveCredits(one, SIX)).map((r) => r.activityDate)).toEqual(["2038-01-09"]);
      expect((await liveCredits(two, SIX)).map((r) => r.activityDate)).toEqual(["2038-01-16"]);

      const rows = await db.$count(ledgerEntry, eq(ledgerEntry.seasonId, SEASON));
      const second = await call();
      expect(await second.json()).toMatchObject({ awards: { paid: 0, voided: 0, failed: 0, pax: body.awards.pax } });
      expect(await db.$count(ledgerEntry, eq(ledgerEntry.seasonId, SEASON))).toBe(rows);
    } finally {
      if (kept === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = kept;
    }
  });
});

describe("one PAX at a time", () => {
  it("a log and the daily run at once pay one 6 Pack", async () => {
    const me = await newPax();
    await posts(me, WEEK_1);
    await Promise.all([evaluate(me), evaluate(me), awards.evaluateEveryone(db, SEASON, NOW)]);
    expect(await liveCredits(me, SIX)).toHaveLength(1);
    const dupes = await db.execute(
      sql`select claim_key from ledger_entry e where kind = 'credit' and season_id = ${SEASON} and not exists (select 1 from ledger_entry v where v.voids_id = e.id) group by claim_key having count(*) > 1`,
    );
    expect(dupes.rows).toHaveLength(0);
  });
});

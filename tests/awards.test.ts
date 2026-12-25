import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AwardChanges, PaidAward, VoidedAward } from "@/app/lib/awards";
import { getDb } from "@/db/client";
import { loadScorecard } from "@/db/scorecard-load";
import { readSeasonFile } from "@/db/season-file";
import { ao, gauntletMonth, ledgerEntry, pax, season } from "@/db/schema";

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
const {
  aosThisMonth, awardProgress, awardsNotice, daysThisWeek, evaluateAwards, gauntletMonths, gauntletToGo, gauntletWaiting,
  GAUNTLET_LIST_REFUSED,
  insteadText, lockedMonths, modifiedGauntlet, sixPacks, sundaySixPack, voidPreview, voidPreviews, voidText,
} = awards;
const { loadPaxHistory } = await import("@/app/lib/organizer-view");

const db = getDb();
const FILE = readSeasonFile("tests/fixtures/season.json");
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
    id: SEASON, name: "Awards test", startsOn: "2038-01-01", endsOn: "2038-03-31", graceDays: 6,
    isPublic: false, ownDates: false, effectiveFrom: "2038-01-01",
  }, FILE);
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

  it("a Gauntlet month is complete on the day its last AO got a post, against that month's own list; the Modified spans months", () => {
    const rows = [...at(["2027-01-05", "2027-01-20"], "a"), ...at(["2027-01-12"], "b"), ...at(["2027-02-02"], "c")];
    const jan = (aoIds: string[]) => [{ month: "2027-01", aoIds }];
    expect(gauntletMonths(rows, jan(["a", "b"]))).toEqual([{ month: "2027-01", day: "2027-01-12", aoIds: ["a", "b"] }]);
    expect(gauntletMonths(rows, jan(["a", "b", "c"]))).toEqual([]);
    // February's list is only "c", so February is complete; January has no list, so it never is.
    expect(gauntletMonths(rows, [{ month: "2027-02", aoIds: ["c"] }])).toEqual([{ month: "2027-02", day: "2027-02-02", aoIds: ["c"] }]);
    expect(gauntletMonths(rows, [{ month: "2027-01", aoIds: [] }])).toEqual([]);
    expect(modifiedGauntlet(rows, ["a", "b", "c"])).toBe("2027-02-02");
    expect(aosThisMonth(rows, ["a", "b", "c"], "2027-01-31")).toBe(2);
  });

  it("a month's list locks at the end of its 1st, Central, or of the season's first day when that is later", () => {
    const s = { startsOn: "2027-01-01", endsOn: "2027-03-31" };
    expect(lockedMonths(s, "2026-12-20")).toEqual([]);
    expect(lockedMonths(s, "2027-01-01")).toEqual([]);
    expect(lockedMonths(s, "2027-01-02")).toEqual(["2027-01"]);
    expect(lockedMonths(s, "2027-02-01")).toEqual(["2027-01"]);
    expect(lockedMonths(s, "2027-03-02")).toEqual(["2027-01", "2027-02", "2027-03"]);
    expect(lockedMonths({ startsOn: "2026-12-04", endsOn: "2027-03-02" }, "2026-12-05")).toEqual(["2026-12"]);
  });

  it("the notices name what was paid and taken back, and the net change", () => {
    const row = (slug: string, activityDate: string, points: number, replaced = false) => ({ slug, activityDate, points, replaced });
    const paid = (slug: string, day: string, points: number) => row(slug, day, points) as unknown as PaidAward;
    const gone = (slug: string, day: string, points: number, replaced = false) => row(slug, day, points, replaced) as unknown as VoidedAward;
    expect(awardsNotice({ paid: [paid("six-pack", "2027-01-09", 5)], voided: [] }, 1)).toBe("Award: 6 Pack for the week of 1.4, +5.");
    expect(awardsNotice({ paid: [paid("gauntlet", "2027-02-03", 10)], voided: [gone("gauntlet-modified", "2027-02-02", 5, true)] }, 1)).toBe(
      "Award: Gauntlet, +10, replaces the Modified Gauntlet (-5). Net +6.",
    );
    expect(awardsNotice({ paid: [], voided: [gone("six-pack", "2027-01-09", 5)] }, -1)).toBe("6 Pack for the week of 1.4 taken back (-5). Net -6.");
    expect(awardsNotice({ paid: [], voided: [] }, 1)).toBeUndefined();
    expect(insteadText([paid("gauntlet-modified", "2027-02-03", 5)], "will")).toBe(
      "The Modified Gauntlet (+5) will pay instead, since this PAX earned it. To stop it, void that award too, or void the posts it uses.",
    );
    expect(insteadText([paid("six-pack", "2027-01-23", 5)], "did")).toBe(
      "Their 6 Pack for the week of 1.18 (+5) paid instead, since this PAX earned it. To stop it, void that award too, or void the posts it uses.",
    );
  });

  it("a void's warning and answer name the takeback first, then what pays instead, and say nothing when no award moves", () => {
    const swap = {
      paid: [{ slug: "gauntlet-modified", activityDate: "2027-02-03", points: 5 } as unknown as PaidAward],
      voided: [{ slug: "gauntlet", activityDate: "2027-02-03", points: 10, replaced: false } as unknown as VoidedAward],
    };
    const STOP = "since this PAX earned it. To stop it, void that award too, or void the posts it uses.";
    expect(voidText(swap, "will")).toBe(`The Gauntlet (-10) will be taken back. The Modified Gauntlet (+5) will pay instead, ${STOP}`);
    expect(voidText(swap, "did")).toBe(`Gauntlet taken back (-10). The Modified Gauntlet (+5) paid instead, ${STOP}`);
    const six = { paid: [], voided: [{ slug: "six-pack", activityDate: "2027-01-09", points: 5, replaced: false } as unknown as VoidedAward] };
    expect(voidText(six, "will")).toBe("Their 6 Pack for the week of 1.4 (-5) will be taken back.");
    expect(voidText({ paid: [], voided: [] }, "will")).toBeUndefined();
  });

  it("the Sunday 6 Pack line never promises a week that cannot make one, and never reports a week from before the season", () => {
    const s = { startsOn: "2027-01-01", endsOn: "2027-03-31" };
    expect(sundaySixPack(4, "2027-01-17", s)).toBe("6 Pack: the week ended Saturday with 4 of 6 days. A new week starts tomorrow.");
    // 12.28 to 1.2 began before the season, and 1.4 to 1.9 is its first full week.
    expect(sundaySixPack(0, "2027-01-03", s)).toBe("6 Pack: the first full week starts tomorrow.");
    // 3.29 to 3.31 is all that is left.
    expect(sundaySixPack(5, "2027-03-28", s)).toBe(
      "6 Pack: the week ended Saturday with 5 of 6 days. The season ends 3.31, so its last week cannot make a 6 Pack.",
    );
    // A season from Wednesday 1.6 to Sunday 3.28: the Sunday before it, and its last day.
    const midweek = { startsOn: "2027-01-06", endsOn: "2027-03-28" };
    expect(sundaySixPack(0, "2027-01-03", midweek)).toBe("6 Pack: the season starts 1.6, so next week cannot make a 6 Pack.");
    expect(sundaySixPack(0, "2027-01-10", midweek)).toBe("6 Pack: the first full week starts tomorrow.");
    expect(sundaySixPack(6, "2027-03-28", midweek)).toBe("6 Pack: the week ended Saturday with 6 of 6 days.");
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

  it("pays the January 6 Pack and Gauntlet when a PAX logs those January days themselves in March or April", async () => {
    const me = await newPax();
    // NOW is 4.2, inside the grace days, so a PAX may still log any day of the season.
    const byPax = async (day: string, aoId: string) =>
      must(await credit(db, { paxId: me, activityId: POST, aoId, day, source: "pax", actor: `pax:${me}`, requestId: randomUUID() }, NOW));
    for (const day of WEEK_1) await byPax(day, A1);
    await byPax("2038-01-12", A2);
    await byPax("2038-01-20", A3);
    const changes = await evaluate(me);
    expect(changes.paid.map((r) => [r.activityId, r.activityDate]).sort()).toEqual(
      [[GAUNTLET, "2038-01-20"], [SIX, "2038-01-09"]].sort(),
    );
    expect(await total(me)).toBe(8 + 5 + 10);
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
    expect(logged[5]).toMatchObject({ awards: "Award: 6 Pack for the week of 1.4, +5.", total: 11 });
    const [award] = await liveCredits(me, SIX);

    expect(must(await undoEntry(null, form({ entryId: ids[2], requestId: randomUUID(), viewDay: VIEW })))).toMatchObject({
      total: 5,
      awards: "6 Pack for the week of 1.4 taken back (-5). Net -6.",
    });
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
    expect(await voidPreview(db, paid.id)).toEqual({ paid: [], voided: [] });
    expect(must(await organizer.voidAction(null, form({ entryId: paid.id, reason: "Fake not earned", requestId: randomUUID() }))).awards).toBeUndefined();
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
    expect(awardsNotice(second, 1)).toBe("Award: Gauntlet, +10, replaces the Modified Gauntlet (-5). Net +6.");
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
});

describe("after an organizer voids an award the evaluator paid", () => {
  const STOP = "To stop it, void that award too, or void the posts it uses.";

  it("a voided Gauntlet: the Modified will pay instead, the PAX page and the void's answer say so, and voiding that too stops it", async () => {
    const me = await newPax();
    await post(me, "2038-02-01", A1);
    await post(me, "2038-02-02", A2);
    await post(me, "2038-02-03", A3);
    const [gauntlet] = (await evaluate(me)).paid;
    const rows = await db.$count(ledgerEntry, eq(ledgerEntry.paxId, me));

    expect(voidText(await voidPreview(db, gauntlet.id), "will")).toBe(
      `The Modified Gauntlet (+5) will pay instead, since this PAX earned it. ${STOP}`,
    );
    // The preview rolls back: nothing was written.
    expect(await db.$count(ledgerEntry, eq(ledgerEntry.paxId, me))).toBe(rows);

    const voided = must(await organizer.voidAction(null, form({ entryId: gauntlet.id, reason: "Fake not earned", requestId: randomUUID() })));
    expect(voided.awards).toBe(`The Modified Gauntlet (+5) paid instead, since this PAX earned it. ${STOP}`);
    const [modified] = await liveCredits(me, MODIFIED);
    expect(modified).toMatchObject({ source: "evaluator", activityDate: "2038-02-03" });

    expect(await voidPreview(db, modified.id)).toEqual({ paid: [], voided: [] });
    expect(must(await organizer.voidAction(null, form({ entryId: modified.id, reason: "Fake not earned", requestId: randomUUID() }))).awards).toBeUndefined();
    await evaluate(me);
    expect([...(await liveCredits(me, GAUNTLET)), ...(await liveCredits(me, MODIFIED))]).toHaveLength(0);
  });

  it("a voided 6 Pack: the third full week will pay instead", async () => {
    const me = await newPax();
    await posts(me, [...WEEK_1, ...WEEK_2, ...WEEK_3]);
    await evaluate(me);
    const [, second] = await liveCredits(me, SIX);
    expect(voidText(await voidPreview(db, second.id), "will")).toBe(
      `Their 6 Pack for the week of 1.18 (+5) will pay instead, since this PAX earned it. ${STOP}`,
    );
    must(await organizer.voidAction(null, form({ entryId: second.id, reason: "Fake not earned", requestId: randomUUID() })));
    expect((await liveCredits(me, SIX)).map((r) => r.activityDate)).toEqual(["2038-01-09", "2038-01-23"]);
  });

  it("a post a paid Gauntlet used warns before its void, only where an award would move, and the answer names the takeback first", async () => {
    const me = await newPax();
    await post(me, "2038-01-10", A2);
    await post(me, "2038-02-01", A1);
    const feb2 = await post(me, "2038-02-02", A2);
    const feb3 = await post(me, "2038-02-03", A3);
    // So voiding 2.1's post moves nothing, and no box shows for it, nor for a
    // post at an AO off the list.
    await post(me, "2038-02-04", A1);
    await post(me, "2038-02-05", OFF_LIST);
    const [gauntlet] = (await evaluate(me)).paid;
    expect(gauntlet).toMatchObject({ slug: "gauntlet", activityDate: "2038-02-03" });
    const rows = await db.$count(ledgerEntry, eq(ledgerEntry.paxId, me));

    const TAKEN = "The Gauntlet (-10) will be taken back.";
    const MOD = `The Modified Gauntlet (+5) will pay instead, since this PAX earned it. ${STOP}`;
    const previews = await voidPreviews(db, me, SEASON, await loadPaxHistory(db, me, SEASON));
    expect(Object.fromEntries(previews)).toEqual({
      [gauntlet.id]: MOD,
      // January's post at the same AO still makes the Modified.
      [feb2.id]: `${TAKEN} ${MOD}`,
      [feb3.id]: TAKEN,
    });
    expect(await db.$count(ledgerEntry, eq(ledgerEntry.paxId, me))).toBe(rows);

    const voided = must(await organizer.voidAction(null, form({ entryId: feb2.id, reason: "Fake wrong AO", requestId: randomUUID() })));
    expect(voided.awards).toBe(`Gauntlet taken back (-10). The Modified Gauntlet (+5) paid instead, since this PAX earned it. ${STOP}`);
    expect(await liveCredits(me, GAUNTLET)).toHaveLength(0);
    expect(await liveCredits(me, MODIFIED)).toHaveLength(1);
  });
});

/** A season of its own: its months lock once, so each timeline needs one. */
const lockSeason = (id: string, year: number) =>
  loadScorecard(db, {
    id, name: `Awards lock test ${id}`, startsOn: `${year}-01-01`, endsOn: `${year}-03-31`, graceDays: 6,
    isPublic: false, ownDates: false, effectiveFrom: `${year}-01-01`,
  }, FILE);
/** Noon Central on `day`, set as the clock. */
function at(day: string) {
  const now = new Date(`${day}T18:00:00Z`);
  vi.setSystemTime(now);
  return now;
}
/** Posts in another season, logged by an organizer after it ends so every date works. */
async function postsIn(seasonId: string, paxId: string, rows: [string, string][]) {
  const after = new Date(`${rows[0][0].slice(0, 4)}-04-02T18:00:00Z`);
  const made = [];
  for (const [day, aoId] of rows)
    made.push(
      must(await credit(db, { paxId, activityId: `${seasonId}-post`, aoId, day, source: "organizer", actor: ORG, requestId: randomUUID() }, after))
        .entry,
    );
  return made;
}
const evaluateOn = (paxId: string, seasonId: string, day: string) => evaluateAwards(db, paxId, seasonId, at(day));
const paidRows = (r: AwardChanges) => r.paid.map((p) => [p.slug, p.activityDate, p.gauntletAos]);
async function lockedLists(seasonId: string) {
  const rows = await db.select().from(gauntletMonth).where(eq(gauntletMonth.seasonId, seasonId)).orderBy(gauntletMonth.month);
  return Object.fromEntries(rows.map((r) => [r.month, r.aoIds]));
}
const evaluatorRows = (seasonId: string) =>
  db.$count(ledgerEntry, and(eq(ledgerEntry.seasonId, seasonId), eq(ledgerEntry.source, "evaluator")));
/** The AO page's Save for one AO, with both boxes as given. */
const saveAo = (aoId: string, aoName: string, box: { list: boolean; on?: boolean }) =>
  organizer.updateAoAction(
    null,
    form({ aoId, name: aoName, kind: "regular", ...(box.on === false ? {} : { active: "on" }), ...(box.list ? { inGauntlet: "on" } : {}) }),
  );
/** Locks the 2038 season's months, so the list changes below never reach it. */
const lockMainSeason = () => awards.lockGauntletMonths(db, { id: SEASON, startsOn: "2038-01-01", endsOn: "2038-03-31" }, NOW);

describe("each month's Gauntlet list locks at the end of its 1st, and a paid award keeps its AOs (a season in 2044)", () => {
  const S = "AWL";
  const L = Array.from({ length: 6 }, (_, i) => `awl-ao-${i + 1}`);
  const [L1, L2, L3, L4, L5, L6] = L;
  const nameOf = (id: string) => `Fake Lock AO ${id.slice(-1)} ${tag}`;
  const save = (id: string, box: { list: boolean; on?: boolean }) => saveAo(id, nameOf(id), box);
  const who: Record<"jan" | "review" | "mod" | "india", string> = { jan: "", review: "", mod: "", india: "" };
  let reviewOffList = "";
  let modOffList = "";

  beforeAll(async () => {
    await lockMainSeason();
    await lockSeason(S, 2044);
    await db.update(ao).set({ inGauntlet: false });
    await db.insert(ao).values(L.map((id) => ({ id, name: nameOf(id) })));
    for (const k of Object.keys(who) as (keyof typeof who)[]) who[k] = await newPax();
  });

  it("a list set before the season counts for January, and the paid Gauntlet keeps the AOs it was judged against", async () => {
    at("2043-12-20");
    for (const id of [L1, L2, L3]) must(await save(id, { list: true }));
    await postsIn(S, who.jan, [["2044-01-05", L1], ["2044-01-06", L2], ["2044-01-07", L3]]);
    [, , , { id: reviewOffList }] = await postsIn(S, who.review, [["2044-01-05", L1], ["2044-01-06", L2], ["2044-01-07", L3], ["2044-01-08", L5]]);
    await postsIn(S, who.mod, [["2044-01-10", L1], ["2044-01-11", L2]]);
    await postsIn(S, who.india, [["2044-01-20", L3]]);

    expect(paidRows(await evaluateOn(who.jan, S, "2044-01-08"))).toEqual([["gauntlet", "2044-01-07", [L1, L2, L3]]]);
    expect(await lockedLists(S)).toEqual({ "2044-01": [L1, L2, L3] });
  });

  it("adding an AO on the 1st pays nothing by itself, and never takes back a paid Gauntlet whose PAX undid a post there", async () => {
    expect(paidRows(await evaluateOn(who.review, S, "2044-01-09"))).toEqual([["gauntlet", "2044-01-07", [L1, L2, L3]]]);
    must(await organizer.voidAction(null, form({ entryId: reviewOffList, reason: "Fake wrong AO", requestId: randomUUID() })));

    at("2044-02-01");
    const before = await evaluatorRows(S);
    for (const id of [L4, L5]) must(await save(id, { list: true }));
    expect(await evaluatorRows(S)).toBe(before);
    expect(await evaluateOn(who.review, S, "2044-02-01")).toMatchObject({ paid: [], voided: [] });
    expect(await evaluateOn(who.review, S, "2044-02-02")).toMatchObject({ paid: [], voided: [] });
    expect(await liveCredits(who.review, `${S}-gauntlet`)).toHaveLength(1);
  });

  it("the Modified pays against the latest locked list and keeps those AOs", async () => {
    [, , , { id: modOffList }] = await postsIn(S, who.mod, [["2044-02-03", L3], ["2044-02-04", L4], ["2044-02-04", L5], ["2044-02-06", L6]]);
    expect(paidRows(await evaluateOn(who.mod, S, "2044-02-07"))).toEqual([["gauntlet-modified", "2044-02-04", [L1, L2, L3, L4, L5]]]);
    expect(await lockedLists(S)).toEqual({ "2044-01": [L1, L2, L3], "2044-02": [L1, L2, L3, L4, L5] });
    must(await organizer.voidAction(null, form({ entryId: modOffList, reason: "Fake wrong AO", requestId: randomUUID() })));
  });

  it("unticking down to one AO on the 1st pays no past month, and an AO turned off before the lock is not on that month's list", async () => {
    at("2044-03-01");
    for (const id of [L1, L2, L4, L5]) must(await save(id, { list: false }));
    expect(await evaluateOn(who.india, S, "2044-03-01")).toMatchObject({ paid: [], voided: [] });
    for (const id of [L1, L2, L6]) must(await save(id, { list: true }));
    must(await save(L4, { list: true, on: false }));

    expect(await evaluateOn(who.india, S, "2044-03-02")).toMatchObject({ paid: [], voided: [] });
    expect((await lockedLists(S))["2044-03"]).toEqual([L1, L2, L3, L6]);
    // Turned back on after the lock: March's list stays as it locked.
    at("2044-03-10");
    must(await save(L4, { list: true }));
    expect((await lockedLists(S))["2044-03"]).toEqual([L1, L2, L3, L6]);
  });

  it("a list that grew to take in an AO where the PAX undid a post never takes their Modified back", async () => {
    expect(await evaluateOn(who.mod, S, "2044-03-10")).toMatchObject({ paid: [], voided: [] });
    expect(await liveCredits(who.mod, `${S}-gauntlet-modified`)).toHaveLength(1);
  });
});

describe("a month with no list pays no Gauntlet, and ticking AOs one at a time on the 1st pays nothing until the lock (a season in 2045)", () => {
  const S = "AWM";
  const M = Array.from({ length: 3 }, (_, i) => `awm-ao-${i + 1}`);
  const [M1, M2, M3] = M;
  const nameOf = (id: string) => `Fake Month AO ${id.slice(-1)} ${tag}`;
  const who: Record<"delta" | "alpha" | "charlie", string> = { delta: "", alpha: "", charlie: "" };

  beforeAll(async () => {
    await lockMainSeason();
    await lockSeason(S, 2045);
    await db.update(ao).set({ inGauntlet: false });
    await db.insert(ao).values(M.map((id) => ({ id, name: nameOf(id) })));
    for (const k of Object.keys(who) as (keyof typeof who)[]) who[k] = await newPax();
  });

  afterAll(async () => {
    await db.update(ao).set({ inGauntlet: false });
    await db.update(ao).set({ inGauntlet: true }).where(inArray(ao.id, LIST));
  });

  it("January had no list, so a full January pays no Gauntlet, and /me says why", async () => {
    await postsIn(S, who.delta, [["2045-01-05", M1], ["2045-01-12", M2], ["2045-01-19", M3]]);
    expect(await evaluateOn(who.delta, S, "2045-01-20")).toMatchObject({ paid: [], voided: [] });
    expect(await lockedLists(S)).toEqual({ "2045-01": [] });
    expect((await awardProgress(db, who.delta, S, "2045-01-20")).gauntlet).toBe(
      "Gauntlet: no AOs were picked for January, so no Gauntlet this month.",
    );
  });

  it("ticking AOs one at a time on 2.1 pays nothing; on 2.2 only the PAX who posted at every locked AO in February gets a Gauntlet", async () => {
    await postsIn(S, who.alpha, [["2045-02-01", M1]]);
    await postsIn(S, who.charlie, [["2045-02-01", M1], ["2045-02-01", M2], ["2045-02-01", M3]]);
    at("2045-02-01");
    for (const id of M) {
      const before = await evaluatorRows(S);
      must(await saveAo(id, nameOf(id), { list: true }));
      expect(await evaluatorRows(S)).toBe(before);
      for (const p of Object.values(who)) expect((await evaluateOn(p, S, "2045-02-01")).paid).toEqual([]);
    }

    expect((await evaluateOn(who.alpha, S, "2045-02-02")).paid).toEqual([]);
    expect(paidRows(await evaluateOn(who.charlie, S, "2045-02-02"))).toEqual([["gauntlet", "2045-02-01", M]]);
    // No Gauntlet for January. The Modified is over the season, against the
    // latest locked list, so January's posts at every AO on it earn that.
    expect(paidRows(await evaluateOn(who.delta, S, "2045-02-02"))).toEqual([["gauntlet-modified", "2045-01-19", M]]);
    expect(await lockedLists(S)).toEqual({ "2045-01": [], "2045-02": M });
  });
});

describe("the AO page writes a due month's list before it saves, with no evaluator run first (seasons in 2046 and 2047)", () => {
  const N = Array.from({ length: 3 }, (_, i) => `awn-ao-${i + 1}`);
  const [N1, N2, N3] = N;
  const nameOf = (id: string) => `Fake Due AO ${id.slice(-1)} ${tag}`;
  const save = (id: string, box: { list: boolean; on?: boolean }) => saveAo(id, nameOf(id), box);

  beforeAll(async () => {
    await lockMainSeason();
    await lockSeason("AWN", 2046);
    await lockSeason("AWO", 2047);
    await db.update(ao).set({ inGauntlet: false });
    await db.insert(ao).values(N.map((id) => ({ id, name: nameOf(id) })));
  });

  afterAll(async () => {
    await db.update(ao).set({ inGauntlet: false });
    await db.update(ao).set({ inGauntlet: true }).where(inArray(ao.id, LIST));
  });

  it("turning an AO off on 2.10, when nothing wrote February's list on 2.2 to 2.9, still locks February as it stood", async () => {
    at("2045-12-20");
    for (const id of N) must(await save(id, { list: true }));
    const [ac, abc] = [await newPax(), await newPax()];
    await postsIn("AWN", ac, [["2046-02-03", N1], ["2046-02-05", N3]]);
    await postsIn("AWN", abc, [["2046-02-03", N1], ["2046-02-04", N2], ["2046-02-05", N3]]);

    at("2046-02-10");
    must(await save(N2, { list: true, on: false }));
    expect(await lockedLists("AWN")).toEqual({ "2046-01": N, "2046-02": N });

    expect(await evaluateOn(ac, "AWN", "2046-02-11")).toMatchObject({ paid: [], voided: [] });
    expect(paidRows(await evaluateOn(abc, "AWN", "2046-02-11"))).toEqual([["gauntlet", "2046-02-05", N]]);
  });

  it("adding an AO to the list on 3.1, when nothing wrote February's list, leaves February as it stood", async () => {
    at("2046-12-20");
    must(await save(N2, { list: true }));
    const abc = await newPax();
    await postsIn("AWO", abc, [["2047-02-03", N1], ["2047-02-04", N2], ["2047-02-05", N3]]);

    at("2047-03-01");
    must(await organizer.addAoAction(null, form({ name: `Fake Due AO new ${tag}`, kind: "regular", inGauntlet: "on" })));
    expect(await lockedLists("AWO")).toEqual({ "2047-01": N, "2047-02": N });

    expect(paidRows(await evaluateOn(abc, "AWO", "2047-03-02"))).toEqual([["gauntlet", "2047-02-05", N]]);
  });
});

describe("what is left for the season-long Gauntlet", () => {
  const names = (...n: number[]) => n.map((i) => ({ name: `Fake Awards AO ${i} ${tag}` }));
  const toGo = (paxId: string, seasonId: string, day: string) => gauntletToGo(db, paxId, seasonId, at(day));
  // A written month never changes, so each test has a season of its own.
  const seasonWith = async (id: string, year: number, lists: Record<string, string[]> = {}) => {
    await lockMainSeason();
    await lockSeason(id, year);
    for (const [month, aoIds] of Object.entries(lists))
      await db.insert(gauntletMonth).values({ seasonId: id, month: `${year}-${month}`, aoIds });
  };

  it("goes by the latest locked month's list, less the AOs posted at in any month", async () => {
    await seasonWith("AWT", 2048, { "01": [A1], "02": [A1, A2, A3] });
    const me = await newPax();
    await postsIn("AWT", me, [["2048-01-06", A2], ["2048-01-07", OFF_LIST]]);
    expect(await toGo(me, "AWT", "2048-02-10")).toEqual(names(1, 3));
  });

  it("goes by the list as it stands before any month has locked", async () => {
    await seasonWith("AWU", 2049);
    const me = await newPax();
    await postsIn("AWU", me, [["2049-01-01", A1]]);
    expect(await toGo(me, "AWU", "2049-01-01")).toEqual(names(2, 3));
  });

  it("is null once a Gauntlet or a Modified Gauntlet is live", async () => {
    await seasonWith("AWV", 2050, { "01": LIST });
    for (const line of ["gauntlet", "gauntlet-modified"]) {
      const me = await newPax();
      expect(await toGo(me, "AWV", "2050-01-10")).toEqual(names(1, 2, 3));
      await byHand(me, `AWV-${line}`, "2050-01-09");
      expect(await toGo(me, "AWV", "2050-01-10")).toBeNull();
    }
  });

  it("is null with an empty list, and once the season is over", async () => {
    await seasonWith("AWW", 2051, { "01": [] });
    await seasonWith("AWX", 2052, { "01": LIST, "02": LIST, "03": LIST });
    const me = await newPax();
    expect(await toGo(me, "AWW", "2051-01-10")).toBeNull();
    expect(await toGo(me, "AWX", "2052-03-31")).toEqual(names(1, 2, 3));
    expect(await toGo(me, "AWX", "2052-04-01")).toBeNull();
  });
});

describe("6 Pack and Gauntlet progress", () => {
  it("counts days this week and Gauntlet AOs this month", async () => {
    const me = await newPax();
    await posts(me, WEEK_2.slice(0, 4));
    await post(me, "2038-01-12", A2);
    expect(await awardProgress(db, me, SEASON, "2038-01-15")).toEqual({
      sixPack: "6 Pack: 4 of 6 days logged this week, Monday to Saturday",
      gauntlet: "Gauntlet: 2 of 3 AOs this month",
    });
  });

  it("on a Sunday says the week ended, and in the season's last partial week says a 6 Pack cannot finish", async () => {
    const me = await newPax();
    await posts(me, WEEK_2.slice(0, 4));
    expect((await awardProgress(db, me, SEASON, "2038-01-17")).sixPack).toBe(
      "6 Pack: the week ended Saturday with 4 of 6 days. A new week starts tomorrow.",
    );
    await posts(me, ["2038-03-29", "2038-03-30"]);
    expect((await awardProgress(db, me, SEASON, "2038-03-30")).sixPack).toBe("6 Pack: the season ends 3.31, so this week cannot make a 6 Pack.");
  });

  it("on a month's 1st, while the list can still change, says the month's Gauntlet is worked out from tomorrow", async () => {
    const me = await newPax();
    await post(me, "2038-02-01", A2);
    const on = (day: string) => awardProgress(db, me, SEASON, day, at(day));
    expect((await on("2038-02-01")).gauntlet).toBe(
      "Gauntlet: 1 of 3 AOs so far. Organizers can change the list until midnight, so this month's Gauntlet is worked out from tomorrow.",
    );
    expect((await on("2038-02-02")).gauntlet).toBe("Gauntlet: 1 of 3 AOs this month");
    // The season's first day is January's list day.
    expect((await on("2038-01-01")).gauntlet).toMatch(/^Gauntlet: 0 of 3 AOs so far\./);
  });

  it("on the season's first and last Sundays, the 6 Pack line follows the season's dates", async () => {
    const me = await newPax();
    await posts(me, ["2038-03-22", "2038-03-23"]);
    expect((await awardProgress(db, me, SEASON, "2038-01-03")).sixPack).toBe("6 Pack: the first full week starts tomorrow.");
    expect((await awardProgress(db, me, SEASON, "2038-03-28")).sixPack).toBe(
      "6 Pack: the week ended Saturday with 2 of 6 days. The season ends 3.31, so its last week cannot make a 6 Pack.",
    );
  });

  it("says when the season's 6 Packs and its Gauntlet are used up, instead of counting toward one that will not pay", async () => {
    const me = await newPax();
    await posts(me, [...WEEK_1, ...WEEK_2, ...WEEK_3]);
    await post(me, "2038-01-19", A2);
    await post(me, "2038-01-20", A3);
    await evaluate(me);
    expect(await awardProgress(db, me, SEASON, "2038-01-22")).toEqual({
      sixPack: "6 Pack: both earned this season.",
      gauntlet: "Gauntlet: earned this season.",
    });
  });
});

describe("the Gauntlet list changes on the first of a month only, Central time", () => {
  const save = (inGauntlet: boolean, name = `Fake Awards AO off the list ${tag}`) =>
    organizer.updateAoAction(null, form({ aoId: OFF_LIST, name, kind: "regular", active: "on", ...(inGauntlet ? { inGauntlet: "on" } : {}) }));
  const listed = async () => (await db.select({ on: ao.inGauntlet }).from(ao).where(eq(ao.id, OFF_LIST)))[0].on;

  const REFUSED = { ok: false, reason: GAUNTLET_LIST_REFUSED, revert: ["inGauntlet"] };

  it.each([
    ["11:30 pm Central on 1.31", "2038-02-01T05:30:00Z", false],
    ["12:30 am Central on 2.1", "2038-02-01T06:30:00Z", true],
    ["11:30 pm Central on 2.1", "2038-02-02T05:30:00Z", true],
    ["12:30 am Central on 2.2", "2038-02-02T06:30:00Z", false],
    ["before the season opens", "2037-12-20T18:00:00Z", true],
  ])("at %s: allowed is %s", async (_when, at, allowed) => {
    vi.setSystemTime(new Date(at));
    // A refusal tells the form to put the box back: nothing was saved.
    expect(await save(true)).toEqual(allowed ? { ok: true } : REFUSED);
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
    expect(await organizer.addAoAction(null, form({ name: `Fake Awards new ${tag}`, kind: "regular", inGauntlet: "on" }))).toEqual(REFUSED);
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

describe("an award carries a log over a tier", () => {
  const startAt = (paxId: string, points: number) =>
    db.insert(ledgerEntry).values({
      id: `adj-${randomUUID().slice(0, 8)}`, seasonId: SEASON, paxId, kind: "adjust", source: "organizer",
      activityDate: "2038-01-02", points, note: "Fake starting total", actor: ORG, requestId: randomUUID(),
    });
  const tap = (day: string, aoId: string) =>
    logActivity(null, form({ activityId: POST, aoId, day, requestId: randomUUID(), viewDay: "2038-04-02" }));

  it("a 6 Pack carries the PAX over Bronze (45 -> 51)", async () => {
    const me = await signedIn();
    await startAt(me, 40);
    await posts(me, WEEK_1.slice(0, 5));
    const r = await tap(WEEK_1[5], A1);
    expect(r).toMatchObject({ ok: true, total: 51, points: 1, awards: "Award: 6 Pack for the week of 1.4, +5.", crossed: "Bronze" });
  });

  it("a Gauntlet that replaces the Modified carries the PAX over Silver (70 -> 76)", async () => {
    const me = await signedIn();
    await startAt(me, 60);
    await post(me, "2038-01-05", A1);
    await post(me, "2038-01-12", A2);
    await post(me, "2038-02-02", A3);
    await evaluate(me);
    await post(me, "2038-03-01", A1);
    await post(me, "2038-03-02", A2);
    expect(await total(me)).toBe(70);
    const r = await tap("2038-03-03", A3);
    expect(r).toMatchObject({ ok: true, total: 76, crossed: "Silver", awards: "Award: Gauntlet, +10, replaces the Modified Gauntlet (-5). Net +6." });
  });

  it("an award landing a PAX already past a tier announces nothing (51 -> 57)", async () => {
    const me = await signedIn();
    await startAt(me, 46);
    await posts(me, WEEK_1.slice(0, 5));
    const r = await tap(WEEK_1[5], A1);
    expect(r).toMatchObject({ ok: true, total: 57 });
    expect(r.ok && r.crossed).toBeUndefined();
  });
});

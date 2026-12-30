import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { and, eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { activity, ledgerEntry, pax, season, weighIn } from "@/db/schema";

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
vi.mock("@/app/lib/auth", () => ({ requireOrganizer: () => Promise.resolve({ actor: "org:wgt-organizer", name: "Fake Organizer" }) }));

const { changeWeight, logActivity, undoEntry } = await import("@/app/log/actions");
const { saveSpecialAction } = await import("@/app/organizer/(signed-in)/specials/actions");
const { reissueLink, signInPhone } = await import("@/app/lib/pax-session");
const { credit, notVoided, totals, voidEntry } = await import("@/app/lib/ledger");
const { deleteWeight, loadWeights, saveStart, saveWeight } = await import("@/app/lib/weight");
const { POUNDS_MESSAGE, poundsLost, poundsOf } = await import("@/app/lib/weight-checks");
const { addRule, createActivity, publish, setKind, setWeightLoss, updateDetails } = await import("@/app/lib/specials");
const { WEIGHT_NEEDS_ONCE, WEIGHT_NEEDS_NEW, WEIGHTS_IN } = await import("@/app/lib/special-checks");
const { loadHistory, loadLogView } = await import("@/app/lib/log-view");
const { loadLatestRows, loadPaxHistory } = await import("@/app/lib/organizer-view");
const { loadPaxPage } = await import("@/app/lib/pax-view");
const { getBoard } = await import("@/app/lib/board");
const { buildTabs } = await import("@/app/lib/sheet");
const { tabId } = await import("@/app/lib/sheet-url");

const db = getDb();
const tag = randomUUID().slice(0, 8);
// Dates no other test file uses, so it is the current season at these moments.
const SEASON = "WGT";
const at = (day: string) => new Date(`${day}T18:00:00Z`);
const DAY1 = "2074-01-02";
const LAST_CHANGE = "2074-01-07";
const LATER = "2074-02-20";
const ORGANIZER = "org:wgt-organizer";

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  Object.entries(fields).forEach(([k, v]) => f.set(k, v));
  return f;
};
function must<T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> {
  expect(r).toMatchObject({ ok: true });
  return r as Extract<T, { ok: true }>;
}

const containing = (text: string) => expect.stringContaining(text) as string;

let paxCount = 0;
async function newPax() {
  const id = `wgt-${tag}-${paxCount++}`;
  await db.insert(pax).values({ id, name: `Fake Weight ${tag} ${paxCount}` });
  return id;
}
async function signedIn() {
  const id = await newPax();
  await reissueLink(db, id, "test");
  await signInPhone(db, id);
  return id;
}

/** A live one-tap special of 10 points, made as an organizer makes one. `loss` turns weights on, as a later edit. */
async function special(loss: number | null = 10, more: { noteRequired?: boolean; capPeriod?: "month" | "season" } = {}) {
  const made = must(
    await createActivity(
      db,
      {
        seasonId: SEASON, name: `Fake loss ${randomUUID().slice(0, 8)}`, hint: "Or add muscle.", noteRequired: more.noteRequired ?? false,
        startsOn: null, endsOn: null, actor: ORGANIZER, rule: { points: 10, capCount: 1, capPeriod: more.capPeriod ?? "season" },
      },
      at(DAY1),
    ),
  );
  must(await publish(db, { activityId: made.id, actor: ORGANIZER }));
  if (loss !== null) must(await setWeightLoss(db, { activityId: made.id, pounds: loss, actor: ORGANIZER }));
  return made.id;
}

const start = (paxId: string, activityId: string, pounds: string, day = DAY1) => saveStart(db, { paxId, activityId, pounds }, at(day));
const weigh = (paxId: string, activityId: string, day: string, pounds: string, today = day) =>
  saveWeight(db, { paxId, activityId, day, pounds }, at(today));
const remove = (paxId: string, activityId: string, day: string, today = day) => deleteWeight(db, { paxId, activityId, day }, at(today));
const tap = (paxId: string, activityId: string, day: string, source: "pax" | "organizer" = "pax") =>
  credit(db, { paxId, activityId, day, source, actor: source === "pax" ? `pax:${paxId}` : ORGANIZER, requestId: randomUUID() }, at(day));
const total = async (paxId: string) => (await totals(db, SEASON, [paxId])).at(0)?.points ?? 0;
const live = (paxId: string) =>
  db.select().from(ledgerEntry).where(and(eq(ledgerEntry.paxId, paxId), eq(ledgerEntry.kind, "credit"), notVoided));
const weights = async (paxId: string, activityId: string, today = LATER) =>
  (await loadWeights(db, paxId, SEASON, today)).find((w) => w.activityId === activityId)!;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await db.insert(season).values({
    id: SEASON, name: "Weight test", startsOn: "2074-01-01", endsOn: "2074-03-31", tiers: [{ name: "Bronze", points: 5 }],
  });
});
beforeEach(() => void vi.setSystemTime(at(LATER)));

describe("the weight box", () => {
  it("takes pounds from 80 to 700 with one decimal, and nothing else", () => {
    expect(["80", "201", "201.5", " 201. ", "700"].map(poundsOf)).toEqual([80, 201, 201.5, 201, 700]);
    for (const bad of ["", "79.9", "700.1", "2010", "20", "-200", "2e2", "201.55", "200 lbs", "91kg", "NaN"]) expect([bad, poundsOf(bad)]).toEqual([bad, null]);
  });

  it("counts in tenths, and a gain is 0 lost", () => {
    expect(poundsLost(200.1, 190.1)).toBe(10);
    expect(poundsLost(200, 190.1)).toBe(9.9);
    expect(poundsLost(200, 205)).toBe(0);
  });

  it("is checked on the server, and the database holds the same limits", async () => {
    const [me, id] = [await newPax(), await special()];
    expect(await start(me, id, "2000")).toEqual({ ok: false, reason: POUNDS_MESSAGE });
    expect(await weights(me, id)).toMatchObject({ start: null, weights: [] });
    await expect(db.insert(weighIn).values({ id: randomUUID(), activityId: id, paxId: me, isStart: true, day: DAY1, pounds: 701 })).rejects.toThrow();
  });
});

describe("the starting weight", () => {
  it("changes through the 7th day, then is fixed, and the same save sent again is fine", async () => {
    const [me, id] = [await newPax(), await special()];
    must(await start(me, id, "230"));
    must(await start(me, id, "231.5", LAST_CHANGE));
    expect(await weights(me, id, LAST_CHANGE)).toMatchObject({ start: 231.5, startDay: DAY1, startOpen: true, startLastDay: LAST_CHANGE });
    expect(await start(me, id, "240", "2074-01-08")).toEqual({ ok: false, reason: "Your starting weight cannot change after January 7." });
    must(await start(me, id, "231.5", "2074-01-08"));
    expect(await weights(me, id, "2074-01-08")).toMatchObject({ start: 231.5, startOpen: false });
  });

  it("can be fixed by a PAX who joins later through the day they entered it, then is fixed", async () => {
    const [me, id] = [await newPax(), await special()];
    expect(await weights(me, id)).toMatchObject({ start: null, startOpen: true, startLastDay: LATER });
    must(await start(me, id, "320", LATER));
    must(await start(me, id, "230", LATER));
    expect(await weights(me, id)).toMatchObject({ start: 230, startDay: LATER, startOpen: true, startLastDay: LATER });
    expect(await start(me, id, "240", "2074-02-21")).toEqual({ ok: false, reason: "Your starting weight cannot change after February 20." });
    expect(await weights(me, id, "2074-02-21")).toMatchObject({ start: 230, startOpen: false, startLastDay: LATER });
  });

  it("locks at midnight Central, both after the 7th day and after a later first entry", async () => {
    const id = await special();
    const save = (paxId: string, pounds: string, utc: string) => saveStart(db, { paxId, activityId: id, pounds }, new Date(utc));
    const [early, seventh, eighth, late] = [await newPax(), await newPax(), await newPax(), await newPax()];
    const fixedAfter = (day: string) => ({ ok: false, reason: `Your starting weight cannot change after ${day}.` });
    // January 7, 11:59 pm Central, is still the 7th day. A first entry then gets no extra day.
    must(await start(early, id, "230"));
    must(await save(early, "231", "2074-01-08T05:59:59Z"));
    must(await save(seventh, "230", "2074-01-08T05:59:59Z"));
    for (const me of [early, seventh]) expect(await save(me, "240", "2074-01-08T06:00:00Z")).toEqual(fixedAfter("January 7"));
    // First entered at midnight, so it has all of the 8th.
    must(await save(eighth, "230", "2074-01-08T06:00:00Z"));
    must(await save(eighth, "231", "2074-01-09T05:59:59Z"));
    expect(await save(eighth, "240", "2074-01-09T06:00:00Z")).toEqual(fixedAfter("January 8"));
    // Already February 21 in UTC, and still the 20th here.
    must(await save(late, "230", "2074-02-21T05:58:00Z"));
    must(await save(late, "231", "2074-02-21T05:59:59Z"));
    expect(await save(late, "240", "2074-02-21T06:00:00Z")).toEqual(fixedAfter("February 20"));
    const starts = await Promise.all([early, seventh, eighth, late].map(async (me) => (await weights(me, id)).start));
    expect(starts).toEqual([231, 230, 231, 231]);
  });

  it("a late one entered on the last day locks when the special ends", async () => {
    const [me, id] = [await newPax(), await special()];
    must(await start(me, id, "230", "2074-03-31"));
    must(await start(me, id, "231", "2074-03-31"));
    expect(await start(me, id, "240", "2074-04-01")).toMatchObject({ ok: false });
    expect(await weights(me, id, "2074-04-01")).toMatchObject({ start: 231, startOpen: false });
  });

  it("a late change settles the points, and later weights count from the new number", async () => {
    const [me, id] = [await newPax(), await special()];
    must(await start(me, id, "230", LATER));
    expect(await weigh(me, id, LATER, "221")).toMatchObject({ points: 0, lost: 9 });
    expect(await start(me, id, "231", LATER)).toMatchObject({ ok: true, points: 10, lost: 10 });
    expect(await start(me, id, "225", LATER)).toMatchObject({ ok: true, points: -10, lost: 4 });
    expect(await total(me)).toBe(0);
    expect(await weigh(me, id, "2074-02-27", "215.1")).toMatchObject({ points: 0, lost: 9.9 });
    expect(await weigh(me, id, "2074-02-28", "215")).toMatchObject({ points: 10, lost: 10 });
    expect(await live(me)).toMatchObject([{ activityDate: "2074-02-28", points: 10 }]);
  });

  it("comes before any other weight, and cannot be set after the last day", async () => {
    const [me, id] = [await newPax(), await special()];
    expect(await weigh(me, id, LATER, "220")).toEqual({ ok: false, reason: "Enter your starting weight first." });
    expect(await start(me, id, "230", "2074-04-02")).toMatchObject({ ok: false });
    must(await start(me, id, "230", LATER));
    expect(await weigh(me, id, "2074-02-01", "210", LATER)).toMatchObject({ ok: false, reason: containing("February 20") });
    expect(await live(me)).toEqual([]);
  });

  it("a change to it can pay the goal or take it back", async () => {
    const [me, id] = [await newPax(), await special()];
    must(await start(me, id, "225"));
    expect(await weigh(me, id, "2074-01-05", "220")).toMatchObject({ ok: true, points: 0, lost: 5 });
    expect(await start(me, id, "230", "2074-01-06")).toMatchObject({ ok: true, points: 10 });
    expect(await start(me, id, "229.9", "2074-01-06")).toMatchObject({ ok: true, points: -10 });
    expect(await total(me)).toBe(0);
  });
});

describe("reaching the goal", () => {
  it("pays the line's points once, on that day, and gaining some back keeps them", async () => {
    const [me, id] = [await newPax(), await special()];
    must(await start(me, id, "230"));
    expect(await weigh(me, id, "2074-02-01", "220.1")).toMatchObject({ points: 0, lost: 9.9 });
    expect(await weigh(me, id, "2074-02-10", "220")).toMatchObject({ points: 10, lost: 10 });
    expect(await weigh(me, id, "2074-02-15", "228")).toMatchObject({ points: 0, lost: 2 });
    expect(await weigh(me, id, "2074-02-20", "215")).toMatchObject({ points: 0 });
    expect(await total(me)).toBe(10);
    expect(await live(me)).toMatchObject([{ activityDate: "2074-02-10", points: 10, source: "evaluator", actor: "system:weight" }]);
  });

  it("uses the same claim as Mark done, so the two never both pay, in either order", async () => {
    const id = await special();
    const [first, second] = [await newPax(), await newPax()];
    must(await tap(first, id, "2074-01-10"));
    must(await start(first, id, "230", LATER));
    expect(await weigh(first, id, LATER, "210")).toMatchObject({ ok: true, points: 0 });
    must(await start(second, id, "230", LATER));
    expect(await weigh(second, id, LATER, "210")).toMatchObject({ points: 10 });
    expect(await tap(second, id, LATER)).toEqual({ ok: false, reason: "Already logged." });
    expect([await total(first), await total(second)]).toEqual([10, 10]);
    expect((await live(first)).map((e) => e.claimKey)).toEqual((await live(second)).map((e) => e.claimKey!.replace(second, first)));
  });

  it("leaves a tap made before weights were turned on as it is", async () => {
    const [me, id] = [await newPax(), await special(null)];
    must(await tap(me, id, "2074-01-03"));
    expect((await loadWeights(db, me, SEASON, LATER)).some((w) => w.activityId === id)).toBe(false);
    must(await setWeightLoss(db, { activityId: id, pounds: 10, actor: ORGANIZER }));
    must(await start(me, id, "230", LATER));
    expect(await weigh(me, id, LATER, "215")).toMatchObject({ points: 0 });
    expect(await live(me)).toMatchObject([{ source: "pax", activityDate: "2074-01-03" }]);
  });

  it("pays a line that asks PAX for a note", async () => {
    const [me, id] = [await newPax(), await special(10, { noteRequired: true })];
    must(await start(me, id, "230"));
    expect(await weigh(me, id, LATER, "215")).toMatchObject({ points: 10 });
  });
});

describe("a mistyped weight", () => {
  it("takes the points back when it is fixed or deleted, and they can be earned again", async () => {
    const [me, id] = [await newPax(), await special()];
    must(await start(me, id, "230"));
    expect(await weigh(me, id, "2074-02-10", "128")).toMatchObject({ points: 10 });
    expect(await weigh(me, id, "2074-02-10", "228")).toMatchObject({ points: -10, lost: 2 });
    expect(await weights(me, id)).toMatchObject({ weights: [{ day: "2074-02-10", pounds: 228 }] });
    expect(await weigh(me, id, "2074-02-12", "120")).toMatchObject({ points: 10 });
    expect(await remove(me, id, "2074-02-12")).toMatchObject({ points: -10 });
    // Sent again after a dropped connection.
    expect(await remove(me, id, "2074-02-12")).toMatchObject({ ok: true, points: 0 });
    expect(await weigh(me, id, "2074-02-18", "219")).toMatchObject({ points: 10 });
    expect(await total(me)).toBe(10);
  });

  it("never takes back the PAX's own tap or an organizer's credit", async () => {
    const id = await special();
    for (const source of ["pax", "organizer"] as const) {
      const me = await newPax();
      must(await start(me, id, "230"));
      must(await tap(me, id, "2074-02-01", source));
      expect(await weigh(me, id, "2074-02-10", "128")).toMatchObject({ points: 0 });
      expect(await remove(me, id, "2074-02-10")).toMatchObject({ points: 0 });
      expect(await live(me)).toMatchObject([{ source, points: 10 }]);
    }
  });

  it("is not paid again after an organizer takes the points away", async () => {
    const [me, id] = [await newPax(), await special()];
    must(await start(me, id, "230"));
    must(await weigh(me, id, "2074-02-10", "219"));
    const [paid] = await live(me);
    must(await voidEntry(db, { entryId: paid.id, actor: ORGANIZER, source: "organizer", note: "Checked", requestId: randomUUID() }, at(LATER)));
    expect(await weigh(me, id, LATER, "215")).toMatchObject({ points: 0 });
    expect(await total(me)).toBe(0);
    expect(await weights(me, id)).toMatchObject({ removed: true });
  });
});

describe("when the organizer moves the dates", () => {
  const move = async (activityId: string, startsOn: string | null, endsOn: string | null) =>
    must(await updateDetails(db, { activityId, name: `Fake moved ${randomUUID().slice(0, 8)}`, hint: "", startsOn, endsOn, noteRequired: false, actor: ORGANIZER }));
  const untap = async (paxId: string) => {
    const [tapped] = await live(paxId);
    must(await voidEntry(db, { entryId: tapped.id, actor: `pax:${paxId}`, source: "pax", requestId: randomUUID(), onlyOwn: { paxId } }, at(LATER)));
  };

  it("pays a weight on the new dates, past an earlier one that is now outside them", async () => {
    const [me, id] = [await newPax(), await special()];
    must(await start(me, id, "230"));
    must(await tap(me, id, "2074-02-05"));
    must(await weigh(me, id, "2074-02-10", "219"));
    await move(id, "2074-02-15", null);
    await untap(me);
    // Not at the goal, so only the old weight reaches it: saved, and nothing paid.
    expect(await weigh(me, id, "2074-02-18", "225", LATER)).toMatchObject({ ok: true, points: 0 });
    expect(await weigh(me, id, LATER, "215")).toMatchObject({ ok: true, points: 10 });
    expect(await live(me)).toMatchObject([{ activityDate: LATER, points: 10, source: "evaluator" }]);
  });

  it("keeps points already paid when another weight is then added, fixed or deleted", async () => {
    for (const [startsOn, endsOn] of [["2074-02-15", null], [null, "2074-02-05"]] as const) {
      const [me, id] = [await newPax(), await special()];
      must(await start(me, id, "230"));
      must(await weigh(me, id, "2074-02-03", "228"));
      expect(await weigh(me, id, "2074-02-10", "219")).toMatchObject({ points: 10 });
      const paid = await live(me);
      await move(id, startsOn, endsOn);
      const inside = startsOn ? "2074-02-16" : "2074-02-04";
      expect(await weigh(me, id, inside, "226", LATER)).toMatchObject({ ok: true, points: 0 });
      expect(await weigh(me, id, inside, "227", LATER)).toMatchObject({ ok: true, points: 0 });
      expect(await remove(me, id, inside, LATER)).toMatchObject({ ok: true, points: 0 });
      expect(await remove(me, id, "2074-02-03", LATER)).toMatchObject({ ok: true, points: 0 });
      expect(await live(me)).toEqual(paid);
    }
  });

  it("still takes the points back when the mistyped weight behind them is deleted", async () => {
    const [me, id] = [await newPax(), await special()];
    must(await start(me, id, "230"));
    expect(await weigh(me, id, "2074-02-10", "129")).toMatchObject({ points: 10 });
    await move(id, "2074-02-15", null);
    expect(await remove(me, id, "2074-02-10", LATER)).toMatchObject({ ok: true, points: -10 });
    expect(await total(me)).toBe(0);
  });
});

describe("when weights are taken", () => {
  it("refuses a future day, a day outside the season, and everything after the last day to log", async () => {
    const [me, id] = [await newPax(), await special()];
    must(await start(me, id, "230"));
    expect(await weigh(me, id, "2074-02-21", "219", LATER)).toMatchObject({ ok: false });
    expect(await weigh(me, id, "2073-12-31", "219", LATER)).toMatchObject({ ok: false });
    must(await weigh(me, id, "2074-03-31", "225", "2074-04-06"));
    expect(await weigh(me, id, "2074-03-30", "219", "2074-04-07")).toMatchObject({ ok: false });
    expect(await remove(me, id, "2074-03-31", "2074-04-07")).toMatchObject({ ok: false });
  });

  it("refuses a line that is hidden or does not track them", async () => {
    const [me, plain, hidden] = [await newPax(), await special(null), await special()];
    await db.update(activity).set({ status: "retired" }).where(eq(activity.id, hidden));
    for (const id of [plain, hidden, "nothing"]) expect(await start(me, id, "230")).toEqual({ ok: false, reason: "Weights are not tracked for this one." });
  });
});

describe("the organizer's setting", () => {
  const save = (activityId: string, weightLoss: string) =>
    saveSpecialAction(null, form({ activityId, weightLoss, kind: "claim", requestId: randomUUID() }));

  it("is one number on the Specials page, and empty turns it off", async () => {
    const id = await special(null);
    const loss = async () => (await db.select().from(activity).where(eq(activity.id, id)))[0].weightLoss;
    for (const bad of ["0", "101", "ten", "2.5"]) expect(await save(id, bad)).toMatchObject({ ok: false, reason: containing("pounds to lose") });
    expect(await save(id, "10")).toEqual({ ok: true, id });
    expect(await loss()).toBe(10);
    expect(await save(id, "")).toEqual({ ok: true, id });
    expect(await loss()).toBeNull();
  });

  it("needs a one-tap line that pays once a season, and keeps it one", async () => {
    const monthly = await special(null, { capPeriod: "month" });
    expect(await save(monthly, "10")).toEqual({ ok: false, reason: WEIGHT_NEEDS_NEW });
    // Once a season from now on, but its older price could still pay twice.
    must(await addRule(db, { activityId: monthly, points: 10, capCount: 1, capPeriod: "season", effectiveFrom: LATER, actor: ORGANIZER }));
    expect(await save(monthly, "10")).toEqual({ ok: false, reason: WEIGHT_NEEDS_NEW });
    expect(WEIGHT_NEEDS_NEW).toMatch(/has had .+ Make a new special/);
    const atAo = randomUUID();
    await db.insert(activity).values({ id: atAo, seasonId: SEASON, slug: atAo, section: "special", name: `Fake AO ${atAo}`, kind: "claim", aoKind: "any_post", updatedBy: "test" });
    expect(await save(atAo, "10")).toEqual({ ok: false, reason: WEIGHT_NEEDS_ONCE });
    const id = await special();
    const rule = { activityId: id, points: 10, capCount: 1, effectiveFrom: LATER, actor: ORGANIZER };
    expect(await addRule(db, { ...rule, capPeriod: "month" })).toEqual({ ok: false, reason: WEIGHT_NEEDS_ONCE });
    expect(await addRule(db, { ...rule, points: 12, capPeriod: "season" })).toMatchObject({ ok: true });
    expect(await setKind(db, { activityId: id, kind: "counter", unit: "lbs", actor: ORGANIZER })).toEqual({ ok: false, reason: WEIGHT_NEEDS_ONCE });
  });

  it("cannot change once a PAX has a weight, so no one's points move", async () => {
    const [me, id] = [await newPax(), await special()];
    must(await start(me, id, "230"));
    expect(await save(id, "12")).toEqual({ ok: false, reason: WEIGHTS_IN });
    expect(await save(id, "")).toEqual({ ok: false, reason: WEIGHTS_IN });
    expect(await save(id, "10")).toEqual({ ok: true, id });
  });
});

describe("changeWeight", () => {
  const send = (fields: Record<string, string>) => changeWeight(null, form({ viewDay: LATER, ...fields }));

  it("saves for the PAX in the cookie, never one named in the form, and answers with no weight", async () => {
    const id = await special();
    const other = await newPax();
    const me = await signedIn();
    expect(await send({ what: "start", activityId: id, pounds: "231.7", paxId: other })).toEqual({ ok: true, text: "Saved." });
    expect(await send({ what: "day", activityId: id, day: LATER, pounds: "227.2" })).toEqual({ ok: true, text: "Saved. 4.5 of 10 lbs lost." });
    expect(await send({ what: "day", activityId: id, day: LATER, pounds: "221.3" })).toEqual({
      ok: true,
      text: "Saved. 10.4 of 10 lbs lost. Goal reached, +10. You reached Bronze.",
    });
    expect(await send({ what: "delete", activityId: id, day: LATER })).toEqual({
      ok: true,
      text: "Deleted. 0 of 10 lbs lost. The goal is no longer reached, so its points were taken back (-10).",
    });
    expect([(await weights(me, id)).start, (await weights(other, id)).start]).toEqual([231.7, null]);
  });

  it("refuses with no sign-in, an odd form, and a page from another day", async () => {
    const id = await special();
    await signedIn();
    expect(await send({ what: "start", activityId: id, pounds: "230", viewDay: "2074-02-19" })).toEqual({ ok: false, reason: "new-day" });
    expect(await send({ what: "clear", activityId: id })).toMatchObject({ ok: false });
    jar.clear();
    expect(await send({ what: "start", activityId: id, pounds: "230" })).toEqual({ ok: false, reason: "Open your personal link first." });
  });

  it("an undone tap is not paid back by weights until the next one is saved", async () => {
    const id = await special();
    const me = await signedIn();
    const tapped = await logActivity(null, form({ activityId: id, day: LATER, requestId: randomUUID(), viewDay: LATER }));
    if (!tapped.ok) throw new Error(tapped.reason);
    await send({ what: "start", activityId: id, pounds: "230" });
    await send({ what: "day", activityId: id, day: LATER, pounds: "215" });
    expect(await undoEntry(null, form({ entryId: tapped.entryId, requestId: randomUUID(), viewDay: LATER }))).toMatchObject({ ok: true, total: 0 });
    expect(await send({ what: "day", activityId: id, day: LATER, pounds: "214" })).toMatchObject({ text: containing("+10") });
    expect(await total(me)).toBe(10);
  });
});

describe("who can see a weight", () => {
  // Weights no other text here could hold.
  const SECRET = ["231.7", "221.3", "219.9"];

  it("only that PAX: no other view, ledger row, note or answer holds one", async () => {
    const id = await special();
    const [me, viewer] = [await newPax(), await newPax()];
    must(await start(me, id, SECRET[0]));
    must(await weigh(me, id, "2074-02-10", SECRET[1]));
    must(await weigh(me, id, "2074-02-12", SECRET[2]));
    must(await remove(me, id, "2074-02-10"));
    must(await weigh(me, id, "2074-02-12", "231.7"));
    must(await weigh(me, id, "2074-02-14", SECRET[1]));
    const now = at(LATER);
    const seen = JSON.stringify({
      paxPage: await loadPaxPage(db, viewer, me, now),
      organizer: await loadPaxHistory(db, me, SEASON),
      latest: await loadLatestRows(db),
      board: await getBoard(db, SEASON),
      own: [await loadHistory(db, me, now), await loadLogView(db, me, now)],
      viewer: [await loadLogView(db, viewer, now), await loadWeights(db, viewer, SEASON, LATER)],
      ledger: await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, me)),
    });
    expect(seen).toContain("Weight goal reached.");
    for (const secret of SECRET) expect(seen).not.toContain(secret);
    expect(JSON.stringify(await loadWeights(db, me, SEASON, LATER))).toContain(SECRET[1]);
  });

  it("the Google Sheet copy holds none, whether weights or a tap paid, or a correction took the points back", async () => {
    const id = await special();
    const [{ name }] = await db.select().from(activity).where(eq(activity.id, id));
    const [byWeight, byTap, corrected, again] = [await newPax(), await newPax(), await newPax(), await newPax()];
    for (const me of [byWeight, byTap, corrected, again]) must(await start(me, id, SECRET[0]));
    must(await tap(byTap, id, "2074-02-05"));
    for (const me of [byWeight, byTap, corrected, again]) must(await weigh(me, id, "2074-02-10", SECRET[1]));
    for (const me of [byTap, corrected, again]) must(await weigh(me, id, "2074-02-10", "230.4"));
    must(await weigh(again, id, "2074-02-12", SECRET[2]));

    const [s] = await db.select().from(season).where(eq(season.id, SEASON));
    const tabs = await buildTabs(db, s);
    // Under the tab's four heading rows: Date, What, AO, Amount, Points, Entered.
    const rows = (paxId: string) => tabs.find((t) => t.id === tabId(paxId))!.rows.slice(4);
    const undone = ["", "Undone entry", "", "", 0, ""];
    const automatic = expect.stringMatching(/, automatic$/) as string;
    expect(rows(byWeight)).toEqual([["2074-02-10", name, "", "", 10, automatic]]);
    expect(rows(byTap)).toEqual([["2074-02-05", name, "", "", 10, expect.stringMatching(/, in the app$/)]]);
    expect(rows(corrected)).toEqual([undone]);
    expect(rows(again)).toEqual([undone, ["2074-02-12", name, "", "", 10, automatic]]);
    for (const secret of [...SECRET, "230.4", "Weight goal reached", "Below the goal"]) expect(JSON.stringify(tabs)).not.toContain(secret);
  });

  it("a failed save names no weight, so none reaches the server's log", async () => {
    const [me, id] = [await newPax(), await special()];
    await db.execute(sql`create function fake_weight_refusal() returns trigger language plpgsql as $$ begin raise exception 'no % here', new.pounds; end $$`);
    await db.execute(sql`create trigger fake_weight_refusal before insert on weigh_in for each row execute function fake_weight_refusal()`);
    try {
      const failed = await start(me, id, SECRET[0]).then(() => null, (e: Error) => e);
      expect(failed).toMatchObject({ message: "Saving a weight failed (P0001)." });
      expect(failed!.cause).toBeUndefined();
      expect(failed!.stack).not.toContain(SECRET[0]);
    } finally {
      await db.execute(sql`drop function fake_weight_refusal() cascade`);
    }
  });

  it("nothing but weight.ts reads the weights, and only the log page and its actions call it", () => {
    const files = ["app", "scripts", "db"].flatMap((dir) =>
      readdirSync(dir, { recursive: true, encoding: "utf8" }).map((f) => `${dir}/${f}`).filter((f) => /\.(tsx?|mjs|sh)$/.test(f)),
    );
    const naming = (what: RegExp) => files.filter((f) => what.test(readFileSync(f, "utf8"))).sort();
    // specials.ts asks only whether a row is there, and reset-pax.ts empties the table.
    expect(naming(/weighIn|weigh_in/)).toEqual(["app/lib/specials.ts", "app/lib/weight.ts", "db/reset-pax.ts", "db/schema.ts"]);
    expect(naming(/lib\/weight"|\.\/weight"/)).toEqual(["app/log/actions.ts", "app/log/page.tsx"]);
    expect(readFileSync("app/lib/specials.ts", "utf8")).not.toMatch(/weighIn\.pounds/);
  });
});

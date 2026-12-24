import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { activity, activityRule, ledgerEntry, pax, season } from "@/db/schema";

// requireOrganizer reads the session cookie, which only exists inside a
// request. Its own tests are in organizer.test.ts. Here it is signed in or out.
const auth = vi.hoisted(() => ({ signedIn: true }));
vi.mock("@/app/lib/auth", () => ({
  requireOrganizer: vi.fn(() => {
    if (!auth.signedIn) return Promise.reject(Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/organizer/sign-in;307;" }));
    return Promise.resolve({ actor: "org:spc-organizer", name: "Fake Organizer" });
  }),
}));
vi.mock("next/cache", () => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));

const { requireOrganizer } = await import("@/app/lib/auth");
const actions = await import("@/app/organizer/(signed-in)/specials/actions");
const { credit, ruleOn, totals, voidEntry } = await import("@/app/lib/ledger");
const { addRule, createActivity, hasLedgerRows, publish, retire, updateDetails } = await import("@/app/lib/specials");
const { ALREADY_LOGGED, POINTS_MESSAGE, SAVED_BEFORE, SET_POINTS_FIRST, TARGET_MESSAGE, TYPE_LOCKED, UNIT_MESSAGE } = await import("@/app/lib/special-checks");
const { loadLogView } = await import("@/app/lib/log-view");
const { lineOn } = await import("@/app/lib/log-lines");
const { loadSpecial, shownPrice } = await import("@/app/lib/specials-view");

const db = getDb();
const tag = randomUUID().slice(0, 8);
const SEASON = "SPC";
const POST = "SPC-post";
// Far from every other test file's season, so none of them sees this one.
const NOW = new Date("2032-01-20T18:00:00Z");
const TODAY = "2032-01-20";
const TOMORROW = "2032-01-21";
const LATER = new Date("2032-01-21T18:00:00Z");
const ACTOR = "org:spc-organizer";

const once = { capCount: 1, capPeriod: "season" as const };

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  Object.entries(fields).forEach(([k, v]) => f.set(k, v));
  return f;
};
const rid = () => ({ requestId: randomUUID() });

function must<T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> {
  expect(r).toMatchObject({ ok: true });
  return r as Extract<T, { ok: true }>;
}

let paxCount = 0;
async function newPax() {
  const id = `spc-${tag}-${paxCount++}`;
  await db.insert(pax).values({ id, name: `Fake Special ${tag} ${paxCount}` });
  return id;
}

const tap = (paxId: string, activityId: string, more: Partial<Parameters<typeof credit>[1]> = {}, now = NOW) =>
  credit(db, { paxId, activityId, day: TODAY, source: "pax", actor: `pax:${paxId}`, requestId: randomUUID(), ...more }, now);

/** A priced, published special, as an organizer would make it. */
async function liveSpecial(name: string, more: { points?: number; startsOn?: string | null; endsOn?: string | null } = {}) {
  const made = must(
    await createActivity(
      db,
      {
        seasonId: SEASON, name, hint: "Do it.", noteRequired: false,
        startsOn: more.startsOn ?? null, endsOn: more.endsOn ?? null, actor: ACTOR,
        rule: { points: more.points ?? 5, ...once },
      },
      NOW,
    ),
  );
  must(await publish(db, { activityId: made.id, actor: ACTOR }));
  return made.id;
}

const rulesOf = (activityId: string) =>
  db.select().from(activityRule).where(eq(activityRule.activityId, activityId)).orderBy(activityRule.version);
const rowOf = async (id: string) => (await db.select().from(activity).where(eq(activity.id, id)))[0];

const counts = async () => ({
  activity: await db.$count(activity),
  rule: await db.$count(activityRule),
  ledger: await db.$count(ledgerEntry),
});

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await db.insert(season).values({
    id: SEASON, name: "Specials test", startsOn: "2032-01-01", endsOn: "2032-03-31",
    tiers: [{ name: "Bronze", points: 50 }],
  });
  // A core line, priced per AO the way the scorecard's post line is.
  await db.insert(activity).values({
    id: POST, seasonId: SEASON, slug: "post", name: "Post at an AO", section: "core", kind: "claim",
    isPost: true, updatedBy: "test",
  });
  await db.insert(activityRule).values({
    id: `${POST}-v1`, activityId: POST, version: 1, points: 1, capPeriod: "day", perAo: true,
    seasonCap: 7, effectiveFrom: "2032-01-01", createdBy: "test",
  });
  await db.update(activity).set({ status: "published" }).where(eq(activity.id, POST));
});

beforeEach(() => {
  auth.signedIn = true;
  vi.mocked(requireOrganizer).mockClear();
});

describe("creating a special", () => {
  it("starts hidden with a first price from the first day of its window", async () => {
    const id = must(
      await createActivity(db, {
        seasonId: SEASON, name: "  Fake GWOT  ", hint: "Do the workout.", noteRequired: true,
        startsOn: "2032-02-01", endsOn: "2032-02-28", actor: ACTOR, rule: { points: 4, capCount: 2, capPeriod: "week" },
      }, NOW),
    ).id;
    expect(id).toBe("SPC-fake-gwot");
    expect(await rowOf(id)).toMatchObject({
      name: "Fake GWOT", hint: "Do the workout.", section: "special", kind: "claim", status: "draft",
      noteRequired: true, startsOn: "2032-02-01", endsOn: "2032-02-28", updatedBy: ACTOR,
    });
    expect(await rulesOf(id)).toMatchObject([{ version: 1, points: 4, capCount: 2, capPeriod: "week", effectiveFrom: "2032-02-01", createdBy: ACTOR }]);
  });

  it("can be made unpriced, like the placeholders", async () => {
    const id = must(
      await createActivity(db, { seasonId: SEASON, name: "Fake blank", hint: "", noteRequired: false, startsOn: null, endsOn: null, actor: ACTOR }, NOW),
    ).id;
    expect(await rulesOf(id)).toEqual([]);
    expect((await rowOf(id)).status).toBe("draft");
  });

  it("refuses a name that another challenge has, in any letter case, and writes nothing", async () => {
    const before = await counts();
    const again = await createActivity(db, { seasonId: SEASON, name: "POST AT AN AO", hint: "", noteRequired: false, startsOn: null, endsOn: null, actor: ACTOR }, NOW);
    expect(again).toEqual({ ok: false, reason: "Another challenge already has that name." });
    expect(await counts()).toEqual(before);
  });

  it("lets one of two creates at the same moment with names that differ only in case win", async () => {
    const make = (name: string) =>
      createActivity(db, { seasonId: SEASON, name, hint: "", noteRequired: false, startsOn: null, endsOn: null, actor: ACTOR, requestId: randomUUID() }, NOW);
    const outs = await Promise.all([make("Fake race new"), make("FAKE RACE NEW")]);
    expect(outs.filter((o) => o.ok)).toHaveLength(1);
    expect(outs.filter((o) => !o.ok)).toEqual([{ ok: false, reason: "Another challenge already has that name." }]);
  });

  it("returns the first special when the same press arrives twice, one after the other or at once", async () => {
    const make = (name: string, requestId: string) =>
      createActivity(db, { seasonId: SEASON, name, hint: "", noteRequired: false, startsOn: null, endsOn: null, actor: ACTOR, requestId, rule: { points: 2, ...once } }, NOW);
    const press = randomUUID();
    const first = must(await make("Fake pressed create", press));
    expect(await make("Fake pressed create", press)).toEqual({ ok: true, id: first.id, repeated: true });
    const again = randomUUID();
    const both = await Promise.all([make("Fake pressed at once", again), make("Fake pressed at once", again)]);
    expect(both.map((o) => o.ok)).toEqual([true, true]);
    expect(new Set(both.map((o) => (o.ok ? o.id : null))).size).toBe(1);
    for (const name of ["Fake pressed create", "Fake pressed at once"]) expect(await db.$count(activity, eq(activity.name, name))).toBe(1);
    // Through the action, as OrgForm sends a repeated press.
    const fields = { seasonId: SEASON, name: "Fake pressed action", hint: "", points: "3", capCount: "1", capPeriod: "season", effectiveFrom: "2032-01-01", startsOn: "", endsOn: "", requestId: randomUUID() };
    const one = await actions.saveSpecialAction(null, form(fields));
    const two = await actions.saveSpecialAction(null, form(fields));
    expect(one).toMatchObject({ ok: true });
    expect(two).toEqual(one);
  });

  it("gives two names that read the same a different id", async () => {
    const a = must(await createActivity(db, { seasonId: SEASON, name: "Fake same-slug", hint: "", noteRequired: false, startsOn: null, endsOn: null, actor: ACTOR }, NOW)).id;
    const b = must(await createActivity(db, { seasonId: SEASON, name: "Fake same slug!", hint: "", noteRequired: false, startsOn: null, endsOn: null, actor: ACTOR }, NOW)).id;
    expect([a, b]).toEqual(["SPC-fake-same-slug", "SPC-fake-same-slug-2"]);
  });

  it("rolls the whole special back when its price is refused", async () => {
    const before = await counts();
    const out = await createActivity(db, {
      seasonId: SEASON, name: "Fake unwanted", hint: "", noteRequired: false, startsOn: null, endsOn: null, actor: ACTOR,
      rule: { points: 101, ...once },
    }, NOW);
    expect(out).toEqual({ ok: false, reason: POINTS_MESSAGE });
    expect(await counts()).toEqual(before);
  });

  it("keeps dates inside the season and in order", async () => {
    const make = (startsOn: string | null, endsOn: string | null) =>
      createActivity(db, { seasonId: SEASON, name: "Fake dates", hint: "", noteRequired: false, startsOn, endsOn, actor: ACTOR }, NOW);
    const before = await counts();
    expect(await make("2031-12-31", null)).toMatchObject({ ok: false, reason: expect.stringContaining("Pick dates from January 1 to March 31") as string });
    expect(await make(null, "2032-04-01")).toMatchObject({ ok: false });
    expect(await make("2032-02-10", "2032-02-09")).toEqual({ ok: false, reason: "The last day comes before the first day." });
    expect(await make("2032-02-30", null)).toEqual({ ok: false, reason: "Pick a date." });
    expect(await counts()).toEqual(before);
  });
});

describe("publishing and retiring", () => {
  it("will not publish an unpriced draft, and leaves it a draft", async () => {
    const id = must(
      await createActivity(db, { seasonId: SEASON, name: "Fake unpriced", hint: "", noteRequired: false, startsOn: null, endsOn: null, actor: ACTOR }, NOW),
    ).id;
    expect(await publish(db, { activityId: id, actor: ACTOR })).toEqual({ ok: false, reason: "Set points before publishing." });
    expect((await rowOf(id)).status).toBe("draft");
    must(await addRule(db, { activityId: id, points: 3, ...once, effectiveFrom: "2032-01-01", actor: ACTOR }, NOW));
    must(await publish(db, { activityId: id, actor: ACTOR }));
    expect((await rowOf(id)).status).toBe("published");
  });

  it("needs a name and dates inside the season", async () => {
    const make = async (id: string, row: Partial<typeof activity.$inferInsert>) => {
      await db.insert(activity).values({ id, seasonId: SEASON, slug: id, name: `Fake odd ${id}`, section: "special", kind: "claim", updatedBy: "test", ...row });
      await db.insert(activityRule).values({ id: `${id}-v1`, activityId: id, version: 1, points: 1, capPeriod: "season", effectiveFrom: "2032-01-01", createdBy: "test" });
      return publish(db, { activityId: id, actor: ACTOR });
    };
    expect(await make("spc-no-name", { name: "  " })).toEqual({ ok: false, reason: "Enter a name." });
    expect(await make("spc-outside", { endsOn: "2032-06-01" })).toMatchObject({ ok: false, reason: expect.stringContaining("Pick dates from") as string });
    expect(await make("spc-backwards", { startsOn: "2032-02-10", endsOn: "2032-02-01" })).toEqual({ ok: false, reason: "The last day comes before the first day." });
    for (const id of ["spc-no-name", "spc-outside", "spc-backwards"]) expect((await rowOf(id)).status).toBe("draft");
  });

  it("shows a published special on a PAX's log at once, and hides it again when retired", async () => {
    const who = await newPax();
    const id = await liveSpecial("Fake log special", { points: 6 });
    const lines = async () => {
      const view = await loadLogView(db, who, NOW);
      return view.state === "open" ? view.lines : [];
    };
    const shown = (await lines()).find((l) => l.id === id);
    expect(shown).toMatchObject({ name: "Fake log special" });
    expect(lineOn(shown!, TODAY)).toMatchObject({ points: 6 });

    must(await tap(who, id));
    must(await retire(db, { activityId: id, actor: ACTOR }));
    expect((await lines()).map((l) => l.id)).not.toContain(id);
    // Retiring keeps what was earned, and publishing again shows it as logged.
    expect((await totals(db, SEASON, [who])).at(0)?.points).toBe(6);
    must(await publish(db, { activityId: id, actor: ACTOR }));
    expect((await lines()).map((l) => l.id)).toContain(id);
  });

  it("does nothing the second time, and says so", async () => {
    const id = await liveSpecial("Fake twice");
    const before = await rowOf(id);
    expect(await publish(db, { activityId: id, actor: ACTOR })).toEqual({ ok: true });
    expect(await rowOf(id)).toEqual(before);
    must(await retire(db, { activityId: id, actor: ACTOR }));
    const retired = await rowOf(id);
    expect(await retire(db, { activityId: id, actor: ACTOR })).toEqual({ ok: true });
    expect(await rowOf(id)).toEqual(retired);
  });

  it("says a challenge is not here", async () => {
    const gone = { activityId: "SPC-nothing", actor: ACTOR };
    for (const out of [await publish(db, gone), await retire(db, gone)])
      expect(out).toEqual({ ok: false, reason: "That challenge is not here." });
  });
});

describe("a new rule", () => {
  it("may start on any day of the season, even a past one, while no row exists", async () => {
    // The February placeholder, priced on 2.3 and dated back to 2.1.
    const id = must(
      await createActivity(db, { seasonId: SEASON, name: "Fake February", hint: "", noteRequired: false, startsOn: "2032-02-01", endsOn: "2032-02-28", actor: ACTOR }, new Date("2032-02-03T18:00:00Z")),
    ).id;
    const out = must(await addRule(db, { activityId: id, points: 5, ...once, effectiveFrom: "2032-02-01", actor: ACTOR }, new Date("2032-02-03T18:00:00Z")));
    expect(out.repeated).toBe(false);
    // And again, backdated, while still no row. Same day, so the later version wins.
    must(await addRule(db, { activityId: id, points: 8, ...once, effectiveFrom: "2032-02-01", actor: ACTOR }, new Date("2032-02-03T18:00:00Z")));
    expect((await rulesOf(id)).map((r) => [r.version, r.points])).toEqual([[1, 5], [2, 8]]);
    expect(await hasLedgerRows(db, id)).toBe(false);
  });

  it("is refused once a row exists, and says when it can start", async () => {
    const who = await newPax();
    const id = await liveSpecial("Fake used");
    must(await tap(who, id));
    const before = await rulesOf(id);
    for (const day of ["2032-01-01", "2032-01-19", TODAY]) {
      expect(await addRule(db, { activityId: id, points: 9, ...once, effectiveFrom: day, actor: ACTOR }, NOW)).toEqual({ ok: false, reason: ALREADY_LOGGED });
    }
    expect(ALREADY_LOGGED).toBe("PAX have already logged this one, so new points can start tomorrow at the earliest.");
    expect(await rulesOf(id)).toEqual(before);
  });

  it("is still refused when the only row was undone", async () => {
    const who = await newPax();
    const id = await liveSpecial("Fake undone");
    const first = must(await tap(who, id));
    must(await voidEntry(db, { entryId: first.entry.id, actor: `pax:${who}`, source: "pax", requestId: randomUUID() }, NOW));
    expect(await hasLedgerRows(db, id)).toBe(true);
    expect(await addRule(db, { activityId: id, points: 9, ...once, effectiveFrom: "2032-01-05", actor: ACTOR }, NOW)).toEqual({ ok: false, reason: ALREADY_LOGGED });
  });

  it("starts tomorrow, and an earlier row keeps the price it was written with", async () => {
    const who = await newPax();
    const id = await liveSpecial("Fake repriced", { points: 5 });
    const first = must(await tap(who, id, { day: TODAY, requestId: randomUUID() }));
    must(await addRule(db, { activityId: id, points: 2, capCount: 3, capPeriod: "day", effectiveFrom: TOMORROW, actor: ACTOR }, NOW));
    expect((await rulesOf(id)).map((r) => [r.version, r.points, r.effectiveFrom])).toEqual([[1, 5, "2032-01-01"], [2, 2, TOMORROW]]);
    // The row already written still says 5, and the cap of one still holds on that day.
    expect((await db.select().from(ledgerEntry).where(eq(ledgerEntry.id, first.entry.id)))[0].points).toBe(5);
    expect(await tap(who, id, { day: TODAY })).toEqual({ ok: false, reason: "Already logged." });
    // From tomorrow it pays 2, three times a day.
    const next = must(await tap(who, id, { day: TOMORROW }, LATER));
    expect(next.entry.points).toBe(2);
    must(await tap(who, id, { day: TOMORROW }, LATER));
    must(await tap(who, id, { day: TOMORROW }, LATER));
    expect(await tap(who, id, { day: TOMORROW }, LATER)).toEqual({ ok: false, reason: "Already logged." });
  });

  it("keeps where it counts and any season limit from the version before", async () => {
    must(await addRule(db, { activityId: POST, points: 2, capCount: 1, capPeriod: "day", effectiveFrom: "2032-03-01", actor: ACTOR }, NOW));
    const [, v2] = await rulesOf(POST);
    expect(v2).toMatchObject({ version: 2, points: 2, perAo: true, seasonCap: 7 });
  });

  it("stays inside the season", async () => {
    const id = await liveSpecial("Fake bounds");
    const before = await rulesOf(id);
    for (const day of ["2031-12-31", "2032-04-01"])
      expect(await addRule(db, { activityId: id, points: 1, ...once, effectiveFrom: day, actor: ACTOR }, NOW)).toMatchObject({
        ok: false,
        reason: expect.stringContaining("Pick a date from January 1 to March 31") as string,
      });
    expect(await rulesOf(id)).toEqual(before);
  });

  it("may start before a version that is already scheduled, and holds until that one starts", async () => {
    const who = await newPax();
    const id = await liveSpecial("Fake scheduled", { points: 5 });
    must(await tap(who, id));
    const daily = { capCount: 1, capPeriod: "day" as const };
    must(await addRule(db, { activityId: id, points: 3, ...daily, effectiveFrom: "2032-03-01", actor: ACTOR }, NOW));
    // In between today's price and the one already scheduled.
    must(await addRule(db, { activityId: id, points: 4, ...daily, effectiveFrom: TOMORROW, actor: ACTOR }, NOW));
    // The special is logged, so today is still refused.
    expect(await addRule(db, { activityId: id, points: 9, ...daily, effectiveFrom: TODAY, actor: ACTOR }, NOW)).toEqual({ ok: false, reason: ALREADY_LOGGED });
    expect((await rulesOf(id)).map((r) => [r.version, r.points, r.effectiveFrom])).toEqual([
      [1, 5, "2032-01-01"],
      [2, 3, "2032-03-01"],
      [3, 4, TOMORROW],
    ]);
    for (const [day, points] of [[TODAY, 5], [TOMORROW, 4], ["2032-02-29", 4], ["2032-03-01", 3], ["2032-03-31", 3]] as const)
      expect({ day, points: (await ruleOn(db, id, day))?.points }).toEqual({ day, points });
    // And a PAX is paid with the version in force on the day.
    const feb = must(await tap(who, id, { day: "2032-02-10" }, new Date("2032-02-10T18:00:00Z")));
    const mar = must(await tap(who, id, { day: "2032-03-05" }, new Date("2032-03-05T18:00:00Z")));
    expect([feb.entry.points, mar.entry.points]).toEqual([4, 3]);
  });

  it("saves one version when the same press arrives twice", async () => {
    const id = await liveSpecial("Fake pressed twice");
    const input = { activityId: id, points: 7, ...once, effectiveFrom: "2032-01-10", actor: ACTOR };
    const first = must(await addRule(db, input, NOW));
    const second = must(await addRule(db, input, NOW));
    expect(second).toMatchObject({ ruleId: first.ruleId, repeated: true });
    expect(await rulesOf(id)).toHaveLength(2);
  });

  it("refuses points and caps the database would refuse, before the database", async () => {
    const id = await liveSpecial("Fake limits");
    const before = await rulesOf(id);
    const send = (more: object) => addRule(db, { activityId: id, points: 1, ...once, effectiveFrom: "2032-01-10", actor: ACTOR, ...more }, NOW);
    for (const points of [-1, 101, 1.5, Number.NaN]) expect(await send({ points })).toEqual({ ok: false, reason: POINTS_MESSAGE });
    for (const capCount of [0, 21, 1.5]) expect(await send({ capCount })).toMatchObject({ ok: false });
    expect(await send({ capPeriod: "year" })).toEqual({ ok: false, reason: "Pick how often it counts." });
    expect(await send({ effectiveFrom: "2032-02-30" })).toEqual({ ok: false, reason: "Pick a date." });
    expect(await rulesOf(id)).toEqual(before);
  });
});

describe("changing words and dates", () => {
  it("never touches a rule", async () => {
    const id = await liveSpecial("Fake words", { points: 4 });
    const rulesBefore = await rulesOf(id);
    must(
      await updateDetails(db, { activityId: id, name: " Fake new words ", hint: "Now longer.", startsOn: "2032-02-01", endsOn: "2032-02-20", noteRequired: true, actor: "org:someone" }),
    );
    expect(await rowOf(id)).toMatchObject({
      name: "Fake new words", hint: "Now longer.", startsOn: "2032-02-01", endsOn: "2032-02-20", noteRequired: true, updatedBy: "org:someone", status: "published",
    });
    expect(await rulesOf(id)).toEqual(rulesBefore);
  });

  it("refuses a name another challenge has, but not its own", async () => {
    const a = await liveSpecial("Fake alpha name");
    await liveSpecial("Fake beta name");
    const change = (name: string) => updateDetails(db, { activityId: a, name, hint: "", startsOn: null, endsOn: null, noteRequired: false, actor: ACTOR });
    expect(await change("fake BETA name")).toEqual({ ok: false, reason: "Another challenge already has that name." });
    must(await change("FAKE ALPHA NAME"));
  });

  it("lets one of two renames at the same moment to names that differ only in case win", async () => {
    for (let round = 0; round < 5; round++) {
      const [a, b] = [await liveSpecial(`Fake race ${round} one`), await liveSpecial(`Fake race ${round} two`)];
      const rename = (activityId: string, name: string) =>
        updateDetails(db, { activityId, name, hint: "", startsOn: null, endsOn: null, noteRequired: false, actor: ACTOR });
      const outs = await Promise.all([rename(a, `Fake race ${round} same`), rename(b, `FAKE RACE ${round} SAME`)]);
      expect(outs.filter((o) => o.ok)).toHaveLength(1);
      expect(outs.filter((o) => !o.ok)).toEqual([{ ok: false, reason: "Another challenge already has that name." }]);
      const twins = await db.$count(activity, sql`lower(${activity.name}) = ${`fake race ${round} same`}`);
      expect(twins).toBe(1);
    }
  });

  it("refuses dates outside the season, backwards dates and a missing name", async () => {
    const id = await liveSpecial("Fake edit dates");
    const before = await rowOf(id);
    const change = (more: object) =>
      updateDetails(db, { activityId: id, name: "Fake edit dates", hint: "", startsOn: null, endsOn: null, noteRequired: false, actor: ACTOR, ...more });
    expect(await change({ startsOn: "2031-12-31" })).toMatchObject({ ok: false });
    expect(await change({ endsOn: "2032-04-01" })).toMatchObject({ ok: false });
    expect(await change({ startsOn: "2032-03-02", endsOn: "2032-03-01" })).toEqual({ ok: false, reason: "The last day comes before the first day." });
    expect(await change({ name: "   " })).toEqual({ ok: false, reason: "Enter a name." });
    expect(await rowOf(id)).toEqual(before);
  });
});

describe("every PAX total", () => {
  it("is the same before and after each editor action", async () => {
    const [a, b, c] = [await newPax(), await newPax(), await newPax()];
    const used = await liveSpecial("Fake totals special", { points: 5 });
    must(await tap(a, used));
    must(await tap(a, POST));
    must(await tap(b, used));
    const undone = must(await tap(c, used));
    must(await voidEntry(db, { entryId: undone.entry.id, actor: `pax:${c}`, source: "pax", requestId: randomUUID() }, NOW));

    // totals() promises no order, so sort before comparing.
    const snapshot = async () => ({
      totals: (await totals(db, SEASON)).sort((x, y) => x.paxId.localeCompare(y.paxId)),
      ledger: await db.$count(ledgerEntry),
    });
    const before = await snapshot();
    expect(before.totals.length).toBeGreaterThanOrEqual(3);

    const steps: [string, () => Promise<unknown>][] = [
      ["create a special", () => createActivity(db, { seasonId: SEASON, name: "Fake brand new", hint: "x", noteRequired: false, startsOn: null, endsOn: null, actor: ACTOR, rule: { points: 9, ...once } }, NOW)],
      ["create a placeholder", () => createActivity(db, { seasonId: SEASON, name: "Fake placeholder", hint: "", noteRequired: false, startsOn: null, endsOn: null, actor: ACTOR }, NOW)],
      ["price a placeholder", () => addRule(db, { activityId: "SPC-fake-placeholder", points: 12, ...once, effectiveFrom: "2032-01-02", actor: ACTOR }, NOW)],
      ["publish it", () => publish(db, { activityId: "SPC-fake-placeholder", actor: ACTOR })],
      ["change a used price from tomorrow", () => addRule(db, { activityId: used, points: 1, ...once, effectiveFrom: TOMORROW, actor: ACTOR }, NOW)],
      ["try to change a used price for today", () => addRule(db, { activityId: used, points: 99, ...once, effectiveFrom: TODAY, actor: ACTOR }, NOW)],
      ["change the words and dates", () => updateDetails(db, { activityId: used, name: "Fake totals renamed", hint: "y", startsOn: "2032-01-05", endsOn: "2032-03-01", noteRequired: true, actor: ACTOR })],
      ["retire it", () => retire(db, { activityId: used, actor: ACTOR })],
      ["publish it again", () => publish(db, { activityId: used, actor: ACTOR })],
      ["change a core line from tomorrow", () => addRule(db, { activityId: POST, points: 3, capCount: 1, capPeriod: "day", effectiveFrom: "2032-03-15", actor: ACTOR }, NOW)],
    ];
    for (const [what, run] of steps) {
      await run();
      expect({ what, ...(await snapshot()) }).toEqual({ what, ...before });
    }

    // The same through the actions an organizer presses.
    for (const [what, run] of [
      ["a save of a price", () => actions.saveSpecialAction(null, form({ activityId: used, points: "4", capCount: "1", capPeriod: "season", effectiveFrom: "2032-02-20", ...rid() }))],
      ["a save of the words", () => actions.saveSpecialAction(null, form({ activityId: used, details: "1", name: "Fake totals again", hint: "z", startsOn: "", endsOn: "", ...rid() }))],
      ["the retire action", () => actions.retireAction(null, form({ activityId: used, ...rid() }))],
      ["the publish action", () => actions.publishAction(null, form({ activityId: used, ...rid() }))],
    ] as const) {
      expect({ what, ...(await run()) }).toMatchObject({ what, ok: true });
      expect({ what, ...(await snapshot()) }).toEqual({ what, ...before });
    }
    // And the price in force is what the editor said.
    const view = await loadSpecial(db, used, new Date("2032-02-21T18:00:00Z"));
    expect(view?.special.inForce).toMatchObject({ points: 4, effectiveFrom: "2032-02-20" });
    expect(view?.logged).toBe(true);
  });
});

describe("one save", () => {
  const save = (fields: Record<string, string>, now = NOW) => {
    vi.setSystemTime(now);
    return actions.saveSpecialAction(null, form({ ...rid(), ...fields }));
  };
  const words = { details: "1", hint: "Do the workout.", startsOn: "", endsOn: "" };
  const price = (points: string, effectiveFrom = "2032-01-01") => ({ points, capCount: "1", capPeriod: "season", effectiveFrom });

  it("creates, edits and publishes in one go", async () => {
    const made = must(await save({ seasonId: SEASON, name: "Fake one go", ...words, kind: "claim", ...price("5"), live: "1" }));
    expect(await rowOf(made.id)).toMatchObject({ name: "Fake one go", status: "published", kind: "claim", updatedBy: ACTOR });
    expect(await rulesOf(made.id)).toMatchObject([{ version: 1, points: 5 }]);

    // A hidden counter with no points, then its type, words, price and Live together.
    const blank = must(await save({ seasonId: SEASON, name: "Fake blank save", ...words, kind: "claim" }));
    expect(await rulesOf(blank.id)).toEqual([]);
    must(await save({ activityId: blank.id, ...words, name: "Fake counted", kind: "counter", setType: "1", unit: "miles", target: "20", ...price("7"), live: "1" }));
    expect(await rowOf(blank.id)).toMatchObject({ name: "Fake counted", kind: "counter", unit: "miles", status: "published" });
    expect(await rulesOf(blank.id)).toMatchObject([{ version: 1, points: 7, target: 20, capCount: 1, capPeriod: "season" }]);
  });

  it("asks for points before anything goes live, and saves nothing", async () => {
    const before = await counts();
    expect(await save({ seasonId: SEASON, name: "Fake no points", ...words, live: "1" })).toEqual({ ok: false, reason: SET_POINTS_FIRST });
    expect(await counts()).toEqual(before);
  });

  it("rolls the rest back when the price is refused", async () => {
    const id = await liveSpecial("Fake keeps its name");
    must(await tap(await newPax(), id));
    const [row, rules] = [await rowOf(id), await rulesOf(id)];
    expect(await save({ activityId: id, ...words, name: "Fake renamed too", ...price("9", TODAY) })).toEqual({ ok: false, reason: ALREADY_LOGGED });
    expect(await rowOf(id)).toEqual(row);
    expect(await rulesOf(id)).toEqual(rules);

    // A new one too: a price outside the season leaves no special behind.
    const before = await counts();
    expect(await save({ seasonId: SEASON, name: "Fake never made", ...words, ...price("5", "2033-01-01") })).toMatchObject({ ok: false });
    expect(await counts()).toEqual(before);
  });

  it("writes no rule version for a new hint", async () => {
    const id = await liveSpecial("Fake hint only");
    const rules = await rulesOf(id);
    must(await save({ activityId: id, ...words, name: "Fake hint only", hint: "Bring a ruck." }));
    expect((await rowOf(id)).hint).toBe("Bring a ruck.");
    expect(await rulesOf(id)).toEqual(rules);
  });

  it.each([
    ["new points and Live", {}, { points: "8", live: "1" }],
    ["new words", {}, { hint: "New words." }],
    ["a new start", {}, { effectiveFrom: "2032-01-05" }],
    ["Hidden, after Live was saved", { live: "1" }, {}],
  ])("does not call a repeated press saved when it was changed first: %s", async (what, first, second) => {
    const fields = { seasonId: SEASON, name: `Fake lost answer, ${what}`, ...words, ...price("5"), ...rid() };
    const made = must(await save({ ...fields, ...first }));
    // The same press again gets the first one's answer.
    expect(await save({ ...fields, ...first })).toEqual(made);
    const [row, rules, before] = [await rowOf(made.id), await rulesOf(made.id), await counts()];
    expect(await save({ ...fields, ...second })).toEqual({ ok: false, reason: SAVED_BEFORE });
    expect(await rowOf(made.id)).toEqual(row);
    expect(await rulesOf(made.id)).toEqual(rules);
    expect(await counts()).toEqual(before);
  });

  it("pays from an earlier first day, and only while no PAX has logged it", async () => {
    const id = await liveSpecial("Fake opens sooner", { startsOn: "2032-01-18" });
    must(await save({ activityId: id, ...words, name: "Fake opens sooner", startsOn: "2032-01-12", fromOpening: "1" }));
    expect((await rulesOf(id)).map((r) => [r.points, r.effectiveFrom])).toEqual([[5, "2032-01-18"], [5, "2032-01-12"]]);
    // A later or unchanged first day writes nothing.
    must(await save({ activityId: id, ...words, name: "Fake opens sooner", startsOn: "2032-01-14", fromOpening: "1" }));
    expect(await rulesOf(id)).toHaveLength(2);

    must(await tap(await newPax(), id));
    const [row, before] = [await rowOf(id), await totals(db, SEASON)];
    expect(await save({ activityId: id, ...words, name: "Fake opens sooner", startsOn: "2032-01-05", fromOpening: "1" })).toEqual({ ok: false, reason: ALREADY_LOGGED });
    expect(await rowOf(id)).toEqual(row);
    expect(await totals(db, SEASON)).toEqual(before);
  });

  it("carries a price changed in the same save back to the earlier first day", async () => {
    const id = await liveSpecial("Fake sooner and more", { startsOn: "2032-01-18" });
    must(await save({ activityId: id, ...words, name: "Fake sooner and more", startsOn: "2032-01-12", ...price("9", "2032-01-18"), fromOpening: "1" }));
    expect((await rulesOf(id)).map((r) => [r.points, r.effectiveFrom])).toEqual([[5, "2032-01-18"], [9, "2032-01-18"], [9, "2032-01-12"]]);
  });

  it("keeps the type after a log", async () => {
    const id = await liveSpecial("Fake logged type");
    must(await tap(await newPax(), id));
    const row = await rowOf(id);
    expect(await save({ activityId: id, kind: "counter", setType: "1", unit: "miles" })).toEqual({ ok: false, reason: TYPE_LOCKED });
    expect(await rowOf(id)).toEqual(row);
  });

  it("starts a new price tomorrow and leaves every total alone", async () => {
    const id = await liveSpecial("Fake tomorrow price", { points: 5 });
    must(await tap(await newPax(), id));
    const before = await totals(db, SEASON);
    must(await save({ activityId: id, ...price("8", TOMORROW) }));
    expect((await rulesOf(id)).map((r) => [r.points, r.effectiveFrom])).toEqual([[5, "2032-01-01"], [8, TOMORROW]]);
    expect(await totals(db, SEASON)).toEqual(before);
  });

  it("retires and publishes again", async () => {
    const id = await liveSpecial("Fake back again");
    must(await actions.retireAction(null, form({ activityId: id })));
    expect((await rowOf(id)).status).toBe("retired");
    // A save of a retired one leaves it retired.
    must(await save({ activityId: id, ...words, name: "Fake back again" }));
    expect((await rowOf(id)).status).toBe("retired");
    must(await actions.publishAction(null, form({ activityId: id })));
    expect((await rowOf(id)).status).toBe("published");
  });
});

describe("every specials action", () => {
  const valid = async () => {
    const id = await liveSpecial(`Fake action ${randomUUID().slice(0, 6)}`);
    return {
      saveSpecialAction: { activityId: id, details: "1", name: `Fake renamed ${tag}`, hint: "Do it.", startsOn: "", endsOn: "", points: "5", capCount: "1", capPeriod: "season", effectiveFrom: "2032-01-10" },
      publishAction: { activityId: id },
      retireAction: { activityId: id },
    } satisfies Record<keyof typeof actions, Record<string, string>>;
  };
  const fresh = { seasonId: SEASON, details: "1", name: "Fake fresh", hint: "Do it.", startsOn: "", endsOn: "", points: "5", capCount: "1", capPeriod: "season", effectiveFrom: "2032-01-01" };

  it("has a case here for every action, so a new one cannot skip this file", async () => {
    expect(Object.keys(await valid()).sort()).toEqual(Object.keys(actions).sort());
  });

  it("rejects a signed-out caller who sends valid input, and writes nothing", async () => {
    const cases = await valid();
    const before = await counts();
    const [row] = await db.select().from(activity).where(eq(activity.id, cases.retireAction.activityId));
    auth.signedIn = false;
    for (const [name, fields] of Object.entries(cases)) {
      const outcome = await actions[name as keyof typeof actions](null, form({ ...fields, ...rid() })).then(
        () => `${name} answered a signed-out caller`,
        (e: { digest?: string }) => (e.digest?.includes("/organizer/sign-in") ? "sent to sign in" : `${name} failed another way`),
      );
      expect(outcome).toBe("sent to sign in");
    }
    expect(await counts()).toEqual(before);
    expect(await rowOf(row.id)).toEqual(row);
  });

  it.each([
    ["a date that does not exist", "saveSpecialAction", { effectiveFrom: "2032-02-30" }, "Pick a date."],
    ["a date that is not a date", "saveSpecialAction", { effectiveFrom: "tomorrow" }, "Pick a date."],
    ["an empty date for a price", "saveSpecialAction", { effectiveFrom: "" }, "Pick a date."],
    ["a first day that does not exist", "saveSpecialAction", { startsOn: "2032-13-01" }, "Pick a date."],
    ["a last day that is not a date", "saveSpecialAction", { endsOn: "soon" }, "Pick a date."],
    ["a first day that does not exist for a new special", "saveSpecialAction", { ...fresh, activityId: undefined, startsOn: "2032-02-30" }, "Pick a date."],
    ["a bad id for a price", "saveSpecialAction", { activityId: "x'; --" }, "That challenge is not here."],
    ["an empty id for details", "saveSpecialAction", { activityId: "" }, "That challenge is not here."],
    ["a bad id to publish", "publishAction", { activityId: "x'; --" }, "That challenge is not here."],
    ["a bad id to retire", "retireAction", { activityId: "a b" }, "That challenge is not here."],
    ["a bad season id", "saveSpecialAction", { ...fresh, activityId: undefined, seasonId: "x'; --" }, "That season is not here."],
    ["-1 points", "saveSpecialAction", { points: "-1" }, POINTS_MESSAGE],
    ["101 points", "saveSpecialAction", { points: "101" }, POINTS_MESSAGE],
    ["1.5 points", "saveSpecialAction", { points: "1.5" }, POINTS_MESSAGE],
    ["an empty points box", "saveSpecialAction", { points: "" }, POINTS_MESSAGE],
    ["spaces in the points box", "saveSpecialAction", { points: "   " }, POINTS_MESSAGE],
    ["-1 points for a new special", "saveSpecialAction", { ...fresh, activityId: undefined, points: "-1" }, POINTS_MESSAGE],
    ["101 points for a new special", "saveSpecialAction", { ...fresh, activityId: undefined, points: "101" }, POINTS_MESSAGE],
    ["1.5 points for a new special", "saveSpecialAction", { ...fresh, activityId: undefined, points: "1.5" }, POINTS_MESSAGE],
    ["an empty points box for a new special", "saveSpecialAction", { ...fresh, activityId: undefined, points: "" }, POINTS_MESSAGE],
    ["0 times", "saveSpecialAction", { capCount: "0" }, "Enter how many times it counts, from 1 to 20."],
    ["21 times", "saveSpecialAction", { capCount: "21" }, "Enter how many times it counts, from 1 to 20."],
    ["an empty times box", "saveSpecialAction", { capCount: "" }, "Enter how many times it counts, from 1 to 20."],
    ["a period that does not exist", "saveSpecialAction", { capPeriod: "year" }, "Pick how often it counts."],
    ["no name", "saveSpecialAction", { ...fresh, activityId: undefined, name: "   " }, "Enter a name."],
    ["a counter with an empty target box", "saveSpecialAction", { ...fresh, activityId: undefined, kind: "counter", unit: "miles", target: "" }, TARGET_MESSAGE],
    ["a counter with a target of 0", "saveSpecialAction", { ...fresh, activityId: undefined, kind: "counter", unit: "miles", target: "0" }, TARGET_MESSAGE],
    ["a counter with no unit", "saveSpecialAction", { ...fresh, activityId: undefined, kind: "counter", unit: " ", target: "100" }, UNIT_MESSAGE],
    ["a type that does not exist", "saveSpecialAction", { ...fresh, activityId: undefined, kind: "award" }, "Pick how PAX log it."],
    ["a type that does not exist for a change", "saveSpecialAction", { setType: "1", kind: "award" }, "Pick how PAX log it."],
    ["a unit with digits", "saveSpecialAction", { setType: "1", kind: "counter", unit: "10k" }, UNIT_MESSAGE],
    ["a target of 1.5", "saveSpecialAction", { target: "1.5" }, TARGET_MESSAGE],
    ["a name that is too long", "saveSpecialAction", { name: "x".repeat(81) }, "Keep the name to 80 characters or fewer."],
    ["a rule that is too long", "saveSpecialAction", { hint: "x".repeat(301) }, "Keep the rule to 300 characters or fewer."],
  ] as const)("returns a message and writes nothing for %s", async (_what, name, change, reason) => {
    const merged: Record<string, string | undefined> = { ...(await valid())[name], ...change, ...rid() };
    // A new special's case drops the id of the one it starts from.
    const fields = Object.fromEntries(Object.entries(merged).filter((f): f is [string, string] => f[1] !== undefined));
    const before = await counts();
    const calls = vi.mocked(requireOrganizer).mock.calls.length;
    const result = await actions[name](null, form(fields));
    expect(result).toEqual({ ok: false, reason });
    expect(await counts()).toEqual(before);
    // The input is read before anyone is asked who is calling.
    expect(vi.mocked(requireOrganizer).mock.calls.length).toBe(calls);
  });

  it("passes the organizer's id to the lib, and an empty day box means the season's own dates", async () => {
    const made = await actions.saveSpecialAction(null, form({ ...fresh, name: `Fake open ${tag}`, ...rid() }));
    expect(made).toMatchObject({ ok: true });
    if (!made.ok) return;
    expect(await rowOf(made.id)).toMatchObject({ startsOn: null, endsOn: null, updatedBy: ACTOR, status: "draft" });
    expect((await rulesOf(made.id))[0]).toMatchObject({ points: 5, createdBy: ACTOR, effectiveFrom: "2032-01-01" });
  });
});

describe("the price the specials list shows", () => {
  const v = (version: number, points: number, effectiveFrom: string) => ({
    version,
    points,
    capCount: 1,
    capPeriod: "day" as const,
    perAo: false,
    seasonCap: null,
    target: null,
    effectiveFrom,
  });

  it("before any price starts, shows the one that pays on the first priced day", () => {
    // Made at 5 from 1.1, repriced to 8 from 1.1, then 3 from 3.1: 1.1 pays 8.
    const rules = [v(1, 5, "2032-01-01"), v(2, 8, "2032-01-01"), v(3, 3, "2032-03-01")];
    expect(shownPrice({ id: "x", rules, inForce: null })).toMatchObject({ version: 2, points: 8 });
  });

  it("a later version with an earlier start pays first", () => {
    const rules = [v(1, 5, "2032-03-01"), v(2, 4, "2032-02-01")];
    expect(shownPrice({ id: "x", rules, inForce: null })).toMatchObject({ version: 2, points: 4 });
  });

  it("shows the price in force once one has started, and nothing when unpriced", () => {
    const now = v(1, 5, "2032-01-01");
    expect(shownPrice({ id: "x", rules: [now, v(2, 9, "2032-06-01")], inForce: now })).toBe(now);
    expect(shownPrice({ id: "x", rules: [], inForce: null })).toBeNull();
  });
});

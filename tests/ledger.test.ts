import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { credit, LOGGING_CLOSED, UNDO_CLOSED, voidEntry, totals, type CreditInput } from "@/app/lib/ledger";
import { currentSeason } from "@/app/lib/season";
import { getDb } from "@/db/client";
import { activity, activityRule, ao, ledgerEntry, pax, season } from "@/db/schema";

const db = getDb();
const SEASON = "L";
// Noon in Chicago on 1.20, so today is 2027-01-20 and PAX may log 1.1 to 1.20.
const NOW = new Date("2027-01-20T18:00:00Z");
const TODAY = "2027-01-20";
const LATE_MARCH = new Date("2027-03-25T18:00:00Z");
// 4.7: the day after the last day to log.
const AFTER_CLOSE = new Date("2027-04-07T18:00:00Z");
const why = (pattern: RegExp) => (e: unknown) =>
  pattern.test(String((e as { cause?: unknown }).cause ?? e));

let n = 0;
const uid = (prefix: string) => `${prefix}-${++n}-${randomUUID().slice(0, 8)}`;

async function newPax() {
  const id = uid("pax");
  await db.insert(pax).values({ id, name: `Fake ${id}` });
  return id;
}

async function newAo(kind: "regular" | "black_ops" | "outpost" = "regular") {
  const id = uid("ao");
  await db.insert(ao).values({ id, name: id, kind });
  return id;
}

type Setup = {
  kind?: "claim" | "award";
  aoKind?: "any_post" | "outpost";
  noteRequired?: boolean;
  publish?: boolean;
  points?: number;
  capCount?: number;
  capPeriod?: "day" | "week" | "month" | "season";
  perAo?: boolean;
  seasonCap?: number | null;
  startsOn?: string;
  endsOn?: string;
};

/** A draft, then its rule, then published: the order the database requires. */
async function newActivity(o: Setup = {}) {
  const id = uid("act");
  await db.insert(activity).values({
    id,
    seasonId: SEASON,
    slug: id,
    name: id,
    section: "special",
    kind: o.kind ?? "claim",
    aoKind: o.aoKind,
    noteRequired: o.noteRequired ?? false,
    startsOn: o.startsOn,
    endsOn: o.endsOn,
    updatedBy: "test",
  });
  await db.insert(activityRule).values({
    id: `${id}-v1`,
    activityId: id,
    version: 1,
    points: o.points ?? 1,
    capCount: o.capCount ?? 1,
    capPeriod: o.capPeriod ?? "day",
    perAo: o.perAo ?? false,
    seasonCap: o.seasonCap ?? null,
    effectiveFrom: "2027-01-01",
    createdBy: "test",
  });
  if (o.publish !== false)
    await db.update(activity).set({ status: "published" }).where(eq(activity.id, id));
  return id;
}

const post = (o: Setup = {}) =>
  newActivity({ aoKind: "any_post", perAo: true, ...o });

const tap = (
  paxId: string,
  activityId: string,
  more: Partial<CreditInput> = {},
  now = NOW,
) =>
  credit(
    db,
    {
      paxId,
      activityId,
      day: TODAY,
      source: "pax",
      actor: `pax:${paxId}`,
      requestId: uid("req"),
      ...more,
    },
    now,
  );

const pointsOf = async (paxId: string) =>
  (await totals(db, SEASON, [paxId])).at(0)?.points ?? 0;

const rowsOf = (paxId: string) =>
  db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, paxId));

function must<T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> {
  expect(r).toMatchObject({ ok: true });
  return r as Extract<T, { ok: true }>;
}

beforeAll(async () => {
  await db.insert(season).values({
    id: SEASON,
    name: "Ledger test",
    startsOn: "2027-01-01",
    endsOn: "2027-03-31",
    tiers: [],
  });
});

describe("posting", () => {
  it("allows one post per AO per day", async () => {
    const p = await newPax();
    const a = await post();
    const ao1 = await newAo();
    must(await tap(p, a, { aoId: ao1 }));
    expect(await tap(p, a, { aoId: ao1 })).toEqual({ ok: false, reason: "Already logged." });
    expect(await pointsOf(p)).toBe(1);
  });

  it("counts two AOs on one day", async () => {
    const p = await newPax();
    const a = await post();
    must(await tap(p, a, { aoId: await newAo() }));
    must(await tap(p, a, { aoId: await newAo("black_ops") }));
    expect(await pointsOf(p)).toBe(2);
  });

  it("asks for an AO", async () => {
    const p = await newPax();
    expect(await tap(p, await post())).toEqual({ ok: false, reason: "Pick an AO." });
  });

  it("keeps Outpost on its own button", async () => {
    const p = await newPax();
    const outpost = await newAo("outpost");
    const regular = await newAo();
    const postId = await post();
    const outpostId = await newActivity({ aoKind: "outpost", perAo: true, points: 3 });
    expect(await tap(p, postId, { aoId: outpost })).toMatchObject({ ok: false });
    expect(await tap(p, outpostId, { aoId: regular })).toMatchObject({ ok: false });
    must(await tap(p, outpostId, { aoId: outpost }));
    expect(await pointsOf(p)).toBe(3);
  });

  it("counts a double tap sent at the same moment once", async () => {
    const p = await newPax();
    const a = await post();
    const input = { paxId: p, activityId: a, aoId: await newAo(), day: TODAY, source: "pax" as const, actor: `pax:${p}`, requestId: uid("req") };
    const [x, y] = await Promise.all([credit(db, input, NOW), credit(db, input, NOW)]);
    expect([must(x).repeated, must(y).repeated].sort()).toEqual([false, true]);
    expect(must(x).entry.id).toBe(must(y).entry.id);
    expect(await rowsOf(p)).toHaveLength(1);
  });

  it("lets only one of two different taps at the same moment through", async () => {
    const p = await newPax();
    const a = await post();
    const aoId = await newAo();
    const results = await Promise.all([tap(p, a, { aoId }), tap(p, a, { aoId })]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await pointsOf(p)).toBe(1);
  });

  it("refuses a request id that another PAX used", async () => {
    const a = await post();
    const aoId = await newAo();
    const [one, two] = [await newPax(), await newPax()];
    const requestId = uid("req");
    must(await tap(one, a, { aoId, requestId }));
    expect(await tap(two, a, { aoId, requestId })).toEqual({ ok: false, reason: "That request was already used." });
  });

  it("needs a note when the activity asks for one", async () => {
    const p = await newPax();
    const a = await newActivity({ noteRequired: true });
    expect(await tap(p, a)).toEqual({ ok: false, reason: "Add a short note." });
    expect(await tap(p, a, { note: "   " })).toMatchObject({ ok: false });
    expect(must(await tap(p, a, { note: " Somewhere far " })).entry.note).toBe("Somewhere far");
  });

  it("refuses a counter, which logs an amount instead", async () => {
    const p = await newPax();
    const id = uid("counter");
    await db.insert(activity).values({ id, seasonId: SEASON, slug: id, name: id, section: "special", kind: "counter", unit: "miles", updatedBy: "test" });
    await db.insert(activityRule).values({ id: `${id}-v1`, activityId: id, version: 1, points: 1, capPeriod: "season", target: 10, effectiveFrom: "2027-01-01", createdBy: "test" });
    await db.update(activity).set({ status: "published" }).where(eq(activity.id, id));
    expect(await tap(p, id)).toEqual({ ok: false, reason: "Log an amount for this one." });
  });
});

describe("undo", () => {
  it("lets a PAX undo then log again, three times over", async () => {
    const p = await newPax();
    const a = await post();
    const aoId = await newAo();
    for (let i = 0; i < 3; i++) {
      const logged = must(await tap(p, a, { aoId })).entry;
      expect(await pointsOf(p)).toBe(1);
      must(await voidEntry(db, { entryId: logged.id, actor: `pax:${p}`, source: "pax", requestId: uid("req"), onlyOwn: { paxId: p } }, NOW));
      expect(await pointsOf(p)).toBe(0);
    }
    must(await tap(p, a, { aoId }));
    expect(await pointsOf(p)).toBe(1);
    const rows = await rowsOf(p);
    expect(rows.filter((r) => r.kind === "credit").map((r) => r.attempt).sort()).toEqual([0, 1, 2, 3]);
    expect(rows.filter((r) => r.kind === "void")).toHaveLength(3);
  });

  it("refuses undo of someone else's row", async () => {
    const [mine, theirs] = [await newPax(), await newPax()];
    const a = await post();
    const row = must(await tap(theirs, a, { aoId: await newAo() })).entry;
    const r = await voidEntry(db, { entryId: row.id, actor: `pax:${mine}`, source: "pax", requestId: uid("req"), onlyOwn: { paxId: mine } }, NOW);
    expect(r).toEqual({ ok: false, reason: "That entry is not here." });
    expect(await pointsOf(theirs)).toBe(1);
  });

  it("lets a PAX undo their own tap from 8 weeks back, and refuses once logging has closed", async () => {
    const p = await newPax();
    const a = await newActivity({ capPeriod: "day" });
    const onlyOwn = { paxId: p };
    const undo = (entryId: string, now: Date) =>
      voidEntry(db, { entryId, actor: `pax:${p}`, source: "pax", requestId: uid("req"), onlyOwn }, now);
    const old = must(await tap(p, a, { day: "2027-01-05" }, LATE_MARCH)).entry;
    const eightWeeks = new Date("2027-03-02T18:00:00Z");
    expect(await undo(old.id, AFTER_CLOSE)).toEqual({ ok: false, reason: UNDO_CLOSED });
    expect(await pointsOf(p)).toBe(1);
    must(await undo(old.id, eightWeeks));
    expect(await pointsOf(p)).toBe(0);
  });

  it("refuses a PAX's undo of an organizer's row, but not an organizer's", async () => {
    const p = await newPax();
    const a = await newActivity({ capPeriod: "day" });
    const byOrganizer = must(await tap(p, a, { source: "organizer", actor: "org:1" })).entry;
    const old = must(await tap(p, a, { day: "2027-01-05", source: "organizer", actor: "org:1" })).entry;
    const undo = (entryId: string, o: { onlyOwn?: { paxId: string } }) =>
      voidEntry(db, { entryId, actor: "x", source: o.onlyOwn ? "pax" : "organizer", requestId: uid("req"), ...o }, NOW);
    expect(await undo(byOrganizer.id, { onlyOwn: { paxId: p } })).toMatchObject({ ok: false });
    expect(await undo(old.id, { onlyOwn: { paxId: p } })).toMatchObject({ ok: false });
    must(await undo(old.id, {}));
    expect(await pointsOf(p)).toBe(1);
  });

  it("cancels a row once, however it is asked", async () => {
    const p = await newPax();
    const row = must(await tap(p, await newActivity())).entry;
    const ask = (requestId: string) => voidEntry(db, { entryId: row.id, actor: "org:1", source: "organizer", requestId }, NOW);
    must(await ask(uid("req")));
    expect(await ask(uid("req"))).toEqual({ ok: false, reason: "Already undone." });
    expect(await pointsOf(p)).toBe(0);
  });

  it("refuses to void a void", async () => {
    const p = await newPax();
    const row = must(await tap(p, await newActivity())).entry;
    const v = must(await voidEntry(db, { entryId: row.id, actor: "org:1", source: "organizer", requestId: uid("req") }, NOW)).entry;
    expect(await voidEntry(db, { entryId: v.id, actor: "org:1", source: "organizer", requestId: uid("req") }, NOW)).toMatchObject({ ok: false });
  });
});

describe("dates and access", () => {
  it("lets a PAX log the season's first day in late March", async () => {
    const p = await newPax();
    const a = await newActivity({ capPeriod: "day" });
    expect(await tap(p, a, { day: "2027-01-01" }, LATE_MARCH)).toMatchObject({ ok: true });
    expect(await pointsOf(p)).toBe(1);
  });

  it("refuses a PAX after the last loggable day and accepts an organizer", async () => {
    const p = await newPax();
    const a = await newActivity({ capPeriod: "day" });
    // The season ends 3.31 and its grace is 6 days, so 4.6 is the last day to log.
    const lastDay = new Date("2027-04-06T18:00:00Z");
    expect(await tap(p, a, { day: "2027-03-31" }, lastDay)).toMatchObject({ ok: true });
    const closed = await tap(p, a, { day: "2027-03-30" }, AFTER_CLOSE);
    expect(closed).toEqual({ ok: false, reason: LOGGING_CLOSED });
    expect(await tap(p, a, { day: "2027-03-30", source: "organizer", actor: "org:1" }, AFTER_CLOSE)).toMatchObject({ ok: true });
    expect(await pointsOf(p)).toBe(2);
  });

  it("refuses the future and dates that do not exist, for everyone", async () => {
    const p = await newPax();
    const a = await newActivity();
    for (const source of ["pax", "organizer"] as const) {
      expect(await tap(p, a, { day: "2027-01-21", source })).toEqual({ ok: false, reason: "Pick a date." });
      expect(await tap(p, a, { day: "2027-02-30", source })).toEqual({ ok: false, reason: "Pick a date." });
    }
  });

  it("refuses a day outside the season or the activity's own dates", async () => {
    const p = await newPax();
    const a = await newActivity({ startsOn: "2027-01-01", endsOn: "2027-01-15" });
    expect(await tap(p, a, { day: "2027-01-16" })).toEqual({ ok: false, reason: "That date is outside this challenge." });
    expect(await tap(p, a, { day: "2026-12-31", source: "organizer", actor: "org:1" })).toMatchObject({ ok: false });
    must(await tap(p, a, { day: "2027-01-15" }));
  });

  it("refuses a draft for a PAX", async () => {
    const p = await newPax();
    const a = await newActivity({ publish: false });
    expect(await tap(p, a)).toEqual({ ok: false, reason: "Not open yet." });
    expect(await tap(p, "does-not-exist")).toEqual({ ok: false, reason: "Not open yet." });
  });

  it("refuses an award for a PAX and lets an organizer give it", async () => {
    const p = await newPax();
    const a = await newActivity({ kind: "award", points: 10, capPeriod: "season" });
    expect(await tap(p, a)).toEqual({ ok: false, reason: "Organizers award this one." });
    must(await tap(p, a, { source: "organizer", actor: "org:1" }));
    expect(await pointsOf(p)).toBe(10);
  });

  it("uses the activity's rule only, so an unpriced activity is not loggable", async () => {
    const p = await newPax();
    const id = uid("unpriced");
    await db.insert(activity).values({ id, seasonId: SEASON, slug: id, name: id, section: "special", kind: "claim", updatedBy: "test" });
    expect(await tap(p, id)).toEqual({ ok: false, reason: "Not open yet." });
    await expect(
      db.update(activity).set({ status: "published" }).where(eq(activity.id, id)),
    ).rejects.toSatisfy(why(/set points before/));
  });
});

describe("caps", () => {
  it("allows one a month", async () => {
    const p = await newPax();
    const a = await newActivity({ capPeriod: "month", points: 3 });
    must(await tap(p, a, { day: "2027-01-15" }));
    expect(await tap(p, a, { day: "2027-01-16" })).toEqual({ ok: false, reason: "Already logged." });
    must(await tap(p, a, { day: "2027-02-02" }, new Date("2027-02-03T18:00:00Z")));
    expect(await pointsOf(p)).toBe(6);
  });

  it("allows one a season", async () => {
    const p = await newPax();
    const a = await newActivity({ capPeriod: "season", points: 10 });
    must(await tap(p, a, { day: "2027-01-15" }));
    expect(await tap(p, a, { day: "2027-01-19" })).toEqual({ ok: false, reason: "Already logged." });
    expect(await tap(p, a, { day: "2027-02-10" }, new Date("2027-02-11T18:00:00Z"))).toEqual({ ok: false, reason: "Already logged." });
    expect(await pointsOf(p)).toBe(10);
  });

  it("allows three a day, and no more", async () => {
    const p = await newPax();
    const a = await newActivity({ capCount: 3, points: 3 });
    for (let i = 0; i < 3; i++) must(await tap(p, a));
    expect(await tap(p, a)).toEqual({ ok: false, reason: "Already logged." });
    must(await tap(p, a, { day: "2027-01-19" }));
    expect(await pointsOf(p)).toBe(12);
  });

  it("stops at the season cap across weeks", async () => {
    const p = await newPax();
    const a = await newActivity({ capPeriod: "week", seasonCap: 2, points: 5 });
    must(await tap(p, a, { day: "2027-01-14" })); // week of 1.11
    expect(await tap(p, a, { day: "2027-01-15" })).toMatchObject({ ok: false }); // same week
    must(await tap(p, a, { day: "2027-01-20" })); // week of 1.18
    expect(await tap(p, a, { day: "2027-02-02" }, new Date("2027-02-03T18:00:00Z"))).toEqual({
      ok: false,
      reason: "Limit reached: 2 this season.",
    });
    expect(await pointsOf(p)).toBe(10);
  });

  it("frees the cap again after an undo", async () => {
    const p = await newPax();
    const a = await newActivity({ capPeriod: "season", seasonCap: 1 });
    const row = must(await tap(p, a)).entry;
    expect(await tap(p, a)).toMatchObject({ ok: false });
    must(await voidEntry(db, { entryId: row.id, actor: "org:1", source: "organizer", requestId: uid("req") }, NOW));
    must(await tap(p, a));
    expect(await pointsOf(p)).toBe(1);
  });
});

describe("the database refuses edits to history", () => {
  it.each([
    ["update ledger_entry", (id: string) => sql`update ledger_entry set points = 99 where id = ${id}`],
    ["delete from ledger_entry", (id: string) => sql`delete from ledger_entry where id = ${id}`],
    ["truncate ledger_entry", () => sql`truncate ledger_entry cascade`],
    ["update activity_rule", () => sql`update activity_rule set points = 99`],
    ["delete from activity_rule", () => sql`delete from activity_rule`],
    ["truncate activity_rule", () => sql`truncate activity_rule cascade`],
  ])("%s", async (_name, statement) => {
    const p = await newPax();
    const row = must(await tap(p, await newActivity())).entry;
    await expect(db.execute(statement(row.id))).rejects.toSatisfy(why(/append-only/));
    expect(await pointsOf(p)).toBe(1);
  });

  it("refuses a second live claim even when the app checks are skipped", async () => {
    const p = await newPax();
    const a = await newActivity();
    const first = must(await tap(p, a)).entry;
    const sneak = (requestId: string) =>
      db.insert(ledgerEntry).values({
        id: uid("e"),
        seasonId: SEASON,
        paxId: p,
        activityId: a,
        ruleId: first.ruleId,
        kind: "credit",
        source: "pax",
        activityDate: TODAY,
        points: first.points,
        claimKey: first.claimKey,
        actor: `pax:${p}`,
        requestId,
      });
    await expect(sneak(uid("req"))).rejects.toSatisfy(why(/ledger_claim_unq/));
    // After an undo the key is free again, once.
    must(await voidEntry(db, { entryId: first.id, actor: "org:1", source: "organizer", requestId: uid("req") }, NOW));
    await sneak(uid("req"));
    await expect(sneak(uid("req"))).rejects.toSatisfy(why(/ledger_claim_unq/));
  });

  it("makes a void cancel exactly one row whatever the void says", async () => {
    const [p, other] = [await newPax(), await newPax()];
    const a = await newActivity({ points: 7 });
    const row = must(await tap(p, a)).entry;
    const liar = {
      id: uid("e"),
      seasonId: SEASON,
      paxId: other, // wrong PAX
      activityId: null,
      kind: "void" as const,
      source: "organizer" as const,
      activityDate: "2030-05-05", // wrong day
      points: 999, // wrong points
      quantity: 50,
      voidsId: row.id,
      actor: "org:1",
      requestId: uid("req"),
    };
    await db.insert(ledgerEntry).values(liar);
    const [stored] = await db.select().from(ledgerEntry).where(eq(ledgerEntry.id, liar.id));
    expect(stored).toMatchObject({ paxId: p, activityId: a, points: -7, quantity: -1, activityDate: TODAY, claimKey: row.claimKey });
    expect(await pointsOf(p)).toBe(0);
    expect(await pointsOf(other)).toBe(0);
    // A second void of the same row is refused by the index.
    await expect(db.insert(ledgerEntry).values({ ...liar, id: uid("e"), requestId: uid("req") })).rejects.toSatisfy(
      why(/ledger_void_unq/),
    );
  });

  it("refuses a void that points at nothing, at a void, or is missing its target", async () => {
    const p = await newPax();
    const base = { seasonId: SEASON, paxId: p, kind: "void" as const, source: "organizer" as const, activityDate: TODAY, points: 0, actor: "org:1" };
    await expect(
      db.insert(ledgerEntry).values({ ...base, id: uid("e"), requestId: uid("req"), voidsId: "nope" }),
    ).rejects.toSatisfy(why(/must point at a credit|ledger_entry_voids_id/));
    await expect(
      db.insert(ledgerEntry).values({ ...base, id: uid("e"), requestId: uid("req") }),
    ).rejects.toSatisfy(why(/must point at a credit|ledger_void_ck/));
    const row = must(await tap(p, await newActivity())).entry;
    const v = must(await voidEntry(db, { entryId: row.id, actor: "org:1", source: "organizer", requestId: uid("req") }, NOW)).entry;
    await expect(
      db.insert(ledgerEntry).values({ ...base, id: uid("e"), requestId: uid("req"), voidsId: v.id }),
    ).rejects.toSatisfy(why(/must point at a credit/));
  });

  it("refuses an adjustment without a reason", async () => {
    const p = await newPax();
    const adjust = (note: string | null) =>
      db.insert(ledgerEntry).values({
        id: uid("e"),
        seasonId: SEASON,
        paxId: p,
        kind: "adjust",
        source: "organizer",
        activityDate: TODAY,
        points: 5,
        note,
        actor: "org:1",
        requestId: uid("req"),
      });
    await expect(adjust(null)).rejects.toSatisfy(why(/ledger_adjust_ck/));
    await expect(adjust("")).rejects.toSatisfy(why(/ledger_adjust_ck/));
    await adjust("Carried over from the sign-up sheet");
    expect(await pointsOf(p)).toBe(5);
  });

  it("refuses a credit with no claim key or rule", async () => {
    const p = await newPax();
    await expect(
      db.insert(ledgerEntry).values({
        id: uid("e"), seasonId: SEASON, paxId: p, kind: "credit", source: "pax",
        activityDate: TODAY, points: 1, actor: "x", requestId: uid("req"),
      }),
    ).rejects.toSatisfy(why(/ledger_credit_ck/));
  });

  it("refuses points on a progress row", async () => {
    const p = await newPax();
    const a = await newActivity();
    await expect(
      db.insert(ledgerEntry).values({
        id: uid("e"), seasonId: SEASON, paxId: p, activityId: a, kind: "progress", source: "pax",
        activityDate: TODAY, points: 1, actor: "x", requestId: uid("req"),
      }),
    ).rejects.toSatisfy(why(/ledger_progress_ck/));
  });
});

describe("rule changes", () => {
  it("move no past points", async () => {
    const p = await newPax();
    const a = await newActivity({ points: 1, capPeriod: "day" });
    must(await tap(p, a, { day: "2027-01-15" }));
    must(await tap(p, a, { day: "2027-01-16" }));
    const before = await pointsOf(p);

    // Version 2 pays 5 from 1.18 on. Rows already written keep their own points.
    await db.insert(activityRule).values({
      id: `${a}-v2`, activityId: a, version: 2, points: 5, capPeriod: "day", effectiveFrom: "2027-01-18", createdBy: "org:1",
    });
    expect(await pointsOf(p)).toBe(before);

    const early = must(await tap(p, a, { day: "2027-01-17" })).entry; // still version 1
    const late = must(await tap(p, a, { day: "2027-01-19" })).entry; // version 2
    expect([early.points, late.points]).toEqual([1, 5]);
    expect(late.ruleId).toBe(`${a}-v2`);
    expect(await pointsOf(p)).toBe(before + 6);

    // Undoing the first row still takes back exactly what it paid.
    const first = (await rowsOf(p)).find((r) => r.activityDate === "2027-01-15")!;
    must(await voidEntry(db, { entryId: first.id, actor: "org:1", source: "organizer", requestId: uid("req") }, NOW));
    expect(await pointsOf(p)).toBe(before + 6 - 1);
  });

  it("use the latest version when two start the same day", async () => {
    const p = await newPax();
    const a = await newActivity({ points: 1 });
    await db.insert(activityRule).values({ id: `${a}-v2`, activityId: a, version: 2, points: 4, capPeriod: "day", effectiveFrom: "2027-01-01", createdBy: "org:1" });
    expect(must(await tap(p, a)).entry.points).toBe(4);
  });
});

describe("totals", () => {
  it("are the sum of every row, adjustments and voids included", async () => {
    const p = await newPax();
    const a = await newActivity({ points: 3 });
    const row = must(await tap(p, a)).entry;
    await db.insert(ledgerEntry).values({
      id: uid("e"), seasonId: SEASON, paxId: p, kind: "adjust", source: "organizer",
      activityDate: TODAY, points: -2, note: "Wrong AO", actor: "org:1", requestId: uid("req"),
    });
    expect(await pointsOf(p)).toBe(1);
    must(await voidEntry(db, { entryId: row.id, actor: "org:1", source: "organizer", requestId: uid("req") }, NOW));
    expect(await pointsOf(p)).toBe(-2);
  });
});

describe("currentSeason", () => {
  it("is the earliest season whose last loggable day has not passed", async () => {
    await db.insert(season).values([
      { id: "far-a", name: "A", startsOn: "2090-01-01", endsOn: "2090-01-10", graceDays: 2, tiers: [] },
      { id: "far-b", name: "B", startsOn: "2090-02-01", endsOn: "2090-02-10", graceDays: 2, tiers: [] },
    ]);
    const at = (iso: string) => currentSeason(db, new Date(iso));
    expect((await at("2090-01-05T18:00:00Z"))?.id).toBe("far-a");
    // endsOn + 2 grace days is 1.12: still loggable that day, gone the next.
    expect((await at("2090-01-12T18:00:00Z"))?.id).toBe("far-a");
    expect((await at("2090-01-13T18:00:00Z"))?.id).toBe("far-b");
    expect(await at("2090-02-13T18:00:00Z")).toBeUndefined();
  });
});

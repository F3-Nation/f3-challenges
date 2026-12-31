import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { activity, activityRule, ledgerEntry, pax, season } from "@/db/schema";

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
// The organizer's sign-in has its own tests in organizer.test.ts. Here every
// organizer action runs as this one.
vi.mock("@/app/lib/auth", () => ({ requireOrganizer: () => Promise.resolve({ actor: "org:prg-organizer", name: "Fake Organizer" }) }));

const { logProgress, undoEntry } = await import("@/app/log/actions");
const organizer = await import("@/app/organizer/(signed-in)/actions");
const { saveSpecialAction } = await import("@/app/organizer/(signed-in)/specials/actions");
const { reissueLink, signInPhone } = await import("@/app/lib/pax-session");
const { LOGGING_CLOSED, notVoided, totals, UNDO_CLOSED, voidEntry } = await import("@/app/lib/ledger");
const { addProgress, settleProgress } = await import("@/app/lib/progress");
const { addRule, createActivity, publish, setDailyLimit, setKind } = await import("@/app/lib/specials");
const { DAILY_LIMIT_PAID, NO_TARGET_ON_TAP, TARGET_MESSAGE, targetDropProblem, TYPE_CHANGED, TYPE_LOCKED, UNIT_MESSAGE } = await import(
  "@/app/lib/special-checks"
);
const { loadHistory, loadLogView } = await import("@/app/lib/log-view");
const { loadPaxHistory } = await import("@/app/lib/organizer-view");
const { amountOf, amountWithUnit, AWARD_REMOVED, countText, isLoggedOut, lineOn, lowerFirst } = await import("@/app/lib/log-lines");

const db = getDb();
const tag = randomUUID().slice(0, 8);
// Far from every other test file's season, so it is the current one at NOW.
const SEASON = "PRG";
const NOW = new Date("2034-02-20T18:00:00Z");
const TODAY = "2034-02-20";
const NEXT_DAY = new Date("2034-02-21T18:00:00Z");
// A week before NOW. A PAX can log any day of the season, so this is not a limit.
const OLDEST = "2034-02-14";
const SEASON_START = "2034-01-01";
// 4.7: the day after the last day to log (3.31 plus 6 grace days).
const AFTER_CLOSE = new Date("2034-04-07T18:00:00Z");
const ORGANIZER = "org:prg-organizer";
const TOMORROW = "2034-02-21";
const AMOUNT = "Enter an amount above 0, like 3 or 2.5.";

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
  const id = `prg-${tag}-${paxCount++}`;
  await db.insert(pax).values({ id, name: `Fake Counter ${tag} ${paxCount}` });
  return id;
}

/** A published counter, made the way the editor makes one. */
async function counter(more: { points?: number; target?: number; endsOn?: string; noteRequired?: boolean } = {}) {
  const made = must(
    await createActivity(
      db,
      {
        seasonId: SEASON, name: `Fake miles ${randomUUID().slice(0, 8)}`, hint: "Ruck or run.",
        noteRequired: more.noteRequired ?? false, startsOn: null, endsOn: more.endsOn ?? null, actor: ORGANIZER,
        kind: "counter", unit: "miles",
        rule: { points: more.points ?? 10, capCount: 1, capPeriod: "season", target: more.target ?? 100 },
      },
      NOW,
    ),
  );
  must(await publish(db, { activityId: made.id, actor: ORGANIZER }));
  return made.id;
}

const add = (paxId: string, activityId: string, amount: number, more: Partial<Parameters<typeof addProgress>[1]> = {}, now = NOW) =>
  addProgress(
    db,
    { paxId, activityId, amount, day: TODAY, source: "pax", actor: `pax:${paxId}`, requestId: randomUUID(), ...more },
    now,
  );

/** The PAX's own undo, as /log and /me send it. */
const undo = (paxId: string, entryId: string, now = NOW) =>
  voidEntry(
    db,
    { entryId, actor: `pax:${paxId}`, source: "pax", requestId: randomUUID(), onlyOwn: { paxId }, then: settleProgress },
    now,
  );

const total = async (paxId: string) => (await totals(db, SEASON, [paxId])).at(0)?.points ?? 0;
const liveAwards = (paxId: string, activityId: string) =>
  db
    .select()
    .from(ledgerEntry)
    .where(and(eq(ledgerEntry.paxId, paxId), eq(ledgerEntry.activityId, activityId), eq(ledgerEntry.kind, "credit"), notVoided));
const rowsOf = (paxId: string) => db.$count(ledgerEntry, eq(ledgerEntry.paxId, paxId));

async function signedIn() {
  const id = await newPax();
  await reissueLink(db, id, "test");
  await signInPhone(db, id);
  return id;
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await db.insert(season).values({
    id: SEASON, name: "Progress test", startsOn: "2034-01-01", endsOn: "2034-03-31",
    tiers: [{ name: "Bronze", points: 50 }],
  });
});

describe("a counter that crosses a tier", () => {
  const amount = (id: string, value: string, requestId = randomUUID()) =>
    logProgress(null, form({ activityId: id, amount: value, day: TODAY, requestId, viewDay: TODAY }));

  it("names the tier when reaching the target pays past it, and not for a part-way amount or a repeat", async () => {
    const [{ tiers }] = await db.select({ tiers: season.tiers }).from(season).where(eq(season.id, SEASON));
    const tier = [...tiers].sort((a, b) => a.points - b.points)[0];
    await signedIn();
    const id = await counter({ points: tier.points + 5, target: 100 });
    const part = await amount(id, "40");
    expect(part).toMatchObject({ ok: true, points: 0 });
    expect(part.ok && part.crossed).toBeUndefined();
    const requestId = randomUUID();
    const done = await amount(id, "60", requestId);
    expect(done).toMatchObject({ ok: true, points: tier.points + 5, crossed: tier.name });
    const again = await amount(id, "60", requestId);
    expect(again).toMatchObject({ ok: true, repeated: true });
    expect(again.ok && again.crossed).toBeUndefined();
  });
});

describe("a bad amount from a PAX", () => {
  it.each([
    ["0", "0"],
    ["0.00", "0.00"],
    ["below 0", "-5"],
    ["not a number", "lots"],
    ["an empty box", ""],
    ["spaces", "   "],
    ["three decimals", "1.234"],
    ["an exponent", "1e3"],
  ])("returns a message and writes nothing for %s", async (_what, amount) => {
    const me = await signedIn();
    const id = await counter();
    const result = await logProgress(
      null,
      form({ activityId: id, amount, day: TODAY, requestId: randomUUID(), viewDay: TODAY }),
    );
    expect(result).toEqual({ ok: false, reason: AMOUNT });
    expect(await rowsOf(me)).toBe(0);
  });

  it("refuses more than the target in one amount", async () => {
    const me = await newPax();
    const id = await counter({ target: 100 });
    expect(await add(me, id, 100.01)).toEqual({ ok: false, reason: "Enter at most 100 miles at a time." });
    expect(await rowsOf(me)).toBe(0);
  });

  it("refuses an amount for a one-tap line", async () => {
    const me = await newPax();
    const tap = must(await createActivity(db, {
      seasonId: SEASON, name: `Fake tap ${tag}`, hint: "", noteRequired: false, startsOn: null, endsOn: null, actor: ORGANIZER,
      rule: { points: 1, capCount: 1, capPeriod: "day" },
    }, NOW)).id;
    must(await publish(db, { activityId: tap, actor: ORGANIZER }));
    expect(await add(me, tap, 5)).toEqual({ ok: false, reason: "Tap Log for this one." });
    expect(await rowsOf(me)).toBe(0);
  });

  it("refuses an amount for a counter that is not published", async () => {
    const me = await newPax();
    const draft = must(await createActivity(db, {
      seasonId: SEASON, name: `Fake draft miles ${tag}`, hint: "", noteRequired: false, startsOn: null, endsOn: null, actor: ORGANIZER,
      kind: "counter", unit: "miles", rule: { points: 5, capCount: 1, capPeriod: "season", target: 10 },
    }, NOW)).id;
    expect(await add(me, draft, 5)).toEqual({ ok: false, reason: "Not open yet." });
    expect(await rowsOf(me)).toBe(0);
  });

  it("refuses an amount from a phone with no sign-in", async () => {
    const me = await signedIn();
    const id = await counter({ target: 100 });
    jar.clear();
    expect(
      await logProgress(null, form({ activityId: id, amount: "5", day: TODAY, requestId: randomUUID(), viewDay: TODAY })),
    ).toEqual({ ok: false, reason: "Open your personal link first." });
    expect(await rowsOf(me)).toBe(0);
  });

  it("asks for a note when the counter wants one", async () => {
    const me = await newPax();
    const id = await counter({ noteRequired: true });
    expect(await add(me, id, 5)).toEqual({ ok: false, reason: "Add a short note." });
    must(await add(me, id, 5, { note: "Fake trail" }));
  });
});

describe("the editor", () => {
  const draftCounter = (rule?: { target?: number }) =>
    createActivity(db, {
      seasonId: SEASON, name: `Fake merkins ${randomUUID().slice(0, 8)}`, hint: "", noteRequired: false,
      startsOn: null, endsOn: null, actor: ORGANIZER, kind: "counter", unit: "merkins",
      rule: rule ? { points: 5, capCount: 1, capPeriod: "season", ...rule } : undefined,
    }, NOW);

  it("cannot publish a counter without a target", async () => {
    const before = await db.$count(activity);
    expect(await draftCounter({})).toEqual({ ok: false, reason: TARGET_MESSAGE });
    expect(await db.$count(activity)).toBe(before);

    const id = must(await draftCounter()).id;
    expect(await publish(db, { activityId: id, actor: ORGANIZER })).toEqual({ ok: false, reason: "Set points before publishing." });
    expect(await addRule(db, { activityId: id, points: 5, capCount: 1, capPeriod: "season", effectiveFrom: TODAY, actor: ORGANIZER }, NOW))
      .toEqual({ ok: false, reason: TARGET_MESSAGE });
    expect(await addRule(db, { activityId: id, points: 5, capCount: 1, capPeriod: "season", effectiveFrom: TODAY, target: 0, actor: ORGANIZER }, NOW))
      .toEqual({ ok: false, reason: TARGET_MESSAGE });
    expect((await db.select().from(activity).where(eq(activity.id, id)))[0].status).toBe("draft");

    must(await addRule(db, { activityId: id, points: 5, capCount: 1, capPeriod: "season", effectiveFrom: TODAY, target: 300, actor: ORGANIZER }, NOW));
    must(await publish(db, { activityId: id, actor: ORGANIZER }));
  });

  it("needs a unit, and keeps a counter paying once a season with its target", async () => {
    expect(
      await createActivity(db, {
        seasonId: SEASON, name: `Fake no unit ${tag}`, hint: "", noteRequired: false, startsOn: null, endsOn: null,
        actor: ORGANIZER, kind: "counter", unit: "", rule: { points: 5, capCount: 1, capPeriod: "season", target: 10 },
      }, NOW),
    ).toEqual({ ok: false, reason: UNIT_MESSAGE });

    const id = must(await draftCounter({ target: 300 })).id;
    // A new price with no target keeps the last one, and a cap sent by mistake is ignored.
    must(await addRule(db, { activityId: id, points: 7, capCount: 3, capPeriod: "day", effectiveFrom: "2034-03-01", actor: ORGANIZER }, NOW));
    const rules = await db.select().from(activityRule).where(eq(activityRule.activityId, id)).orderBy(activityRule.version);
    expect(rules.map((r) => [r.points, r.target, r.capCount, r.capPeriod])).toEqual([
      [5, 300, 1, "season"],
      [7, 300, 1, "season"],
    ]);
  });

  it("turns a placeholder into a counter, then refuses a type change once points are set", async () => {
    const id = must(await createActivity(db, {
      seasonId: SEASON, name: `Fake placeholder ${tag}`, hint: "", noteRequired: false, startsOn: null, endsOn: null, actor: ORGANIZER,
    }, NOW)).id;
    expect(await setKind(db, { activityId: id, kind: "counter", unit: "4 miles", actor: ORGANIZER })).toEqual({ ok: false, reason: UNIT_MESSAGE });
    must(await setKind(db, { activityId: id, kind: "counter", unit: " miles ", actor: ORGANIZER }));
    expect((await db.select().from(activity).where(eq(activity.id, id)))[0]).toMatchObject({ kind: "counter", unit: "miles" });

    must(await addRule(db, { activityId: id, points: 10, capCount: 1, capPeriod: "season", effectiveFrom: TODAY, target: 50, actor: ORGANIZER }, NOW));
    // The database refuses this, and the organizer reads a plain sentence.
    expect(await setKind(db, { activityId: id, kind: "claim", unit: null, actor: ORGANIZER })).toEqual({ ok: false, reason: TYPE_LOCKED });
    expect((await db.select().from(activity).where(eq(activity.id, id)))[0]).toMatchObject({ kind: "counter", unit: "miles" });
  });

  it("refuses a target on a one-tap line", async () => {
    const id = must(await createActivity(db, {
      seasonId: SEASON, name: `Fake one tap ${tag}`, hint: "", noteRequired: false, startsOn: null, endsOn: null, actor: ORGANIZER,
    }, NOW)).id;
    expect(await addRule(db, { activityId: id, points: 1, capCount: 1, capPeriod: "day", effectiveFrom: TODAY, target: 10, actor: ORGANIZER }, NOW))
      .toEqual({ ok: false, reason: NO_TARGET_ON_TAP });
  });
});

describe("crossing the target", () => {
  it("pays once, never twice", async () => {
    const me = await newPax();
    const id = await counter({ points: 10, target: 100 });

    expect(await add(me, id, 60)).toMatchObject({ ok: true, awarded: false, award: null, soFar: 60, target: 100 });
    expect(await total(me)).toBe(0);

    const crossed = must(await add(me, id, 50));
    expect(crossed).toMatchObject({ awarded: true, soFar: 110 });
    expect(crossed.award).toMatchObject({ kind: "credit", source: "evaluator", points: 10, activityDate: TODAY, actor: "system:progress" });
    expect(await total(me)).toBe(10);

    expect(await add(me, id, 30)).toMatchObject({ ok: true, awarded: false, soFar: 140 });
    expect(await add(me, id, 100)).toMatchObject({ ok: true, awarded: false, soFar: 240 });
    expect(await total(me)).toBe(10);
    expect(await liveAwards(me, id)).toHaveLength(1);
  });

  it("pays on exactly the target, with decimals added exactly", async () => {
    const me = await newPax();
    const id = await counter({ target: 3 });
    for (const amount of [0.1, 0.2, 0.7]) must(await add(me, id, amount));
    expect(await add(me, id, 1.99)).toMatchObject({ ok: true, awarded: false, soFar: 2.99 });
    expect(await add(me, id, 0.01)).toMatchObject({ ok: true, awarded: true, soFar: 3 });
  });

  it("counts two amounts sent at once, and pays once", async () => {
    const me = await newPax();
    const id = await counter({ target: 100 });
    const results = await Promise.all([add(me, id, 50), add(me, id, 50), add(me, id, 50)]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && r.awarded)).toHaveLength(1);
    expect(await liveAwards(me, id)).toHaveLength(1);
    expect(await total(me)).toBe(10);
  });

  it("counts the same press sent twice at once as one amount", async () => {
    const me = await newPax();
    const id = await counter({ target: 100 });
    const requestId = randomUUID();
    const [x, y] = await Promise.all([add(me, id, 100, { requestId }), add(me, id, 100, { requestId })]);
    expect([x, y].map((r) => r.ok && r.repeated).sort()).toEqual([false, true]);
    expect(await rowsOf(me)).toBe(2); // the amount and its award
    expect(await total(me)).toBe(10);
    // Another PAX cannot reuse it.
    expect(await add(await newPax(), id, 5, { requestId })).toEqual({ ok: false, reason: "That request was already used." });
  });
});

describe("undo", () => {
  it("keeps the award while the sum stays at or above the target", async () => {
    const me = await newPax();
    const id = await counter({ target: 100 });
    must(await add(me, id, 100));
    const extra = must(await add(me, id, 20));
    must(await undo(me, extra.entry.id));
    expect(await liveAwards(me, id)).toHaveLength(1);
    expect(await total(me)).toBe(10);
  });

  it("below the target voids the award with it, and crossing again pays again", async () => {
    const me = await newPax();
    const id = await counter({ points: 10, target: 100 });
    must(await add(me, id, 60));
    const crossing = must(await add(me, id, 50));
    expect(await total(me)).toBe(10);

    must(await undo(me, crossing.entry.id));
    expect(await total(me)).toBe(0);
    expect(await liveAwards(me, id)).toHaveLength(0);
    const [voided] = await db
      .select()
      .from(ledgerEntry)
      .where(and(eq(ledgerEntry.voidsId, crossing.award!.id)));
    expect(voided).toMatchObject({ source: "evaluator", actor: "system:progress", points: -10 });

    expect(await add(me, id, 30)).toMatchObject({ ok: true, awarded: false, soFar: 90 });
    const again = must(await add(me, id, 45));
    expect(again).toMatchObject({ awarded: true, soFar: 135 });
    expect(again.award?.attempt).toBe(1);
    expect(await total(me)).toBe(10);

    // And down again, and up again.
    must(await undo(me, again.entry.id));
    expect(await total(me)).toBe(0);
    must(await add(me, id, 10));
    expect(await total(me)).toBe(10);
  });

  it("works the same through the log page's actions", async () => {
    const me = await signedIn();
    const id = await counter({ points: 10, target: 100 });
    const send = (amount: string) =>
      logProgress(null, form({ activityId: id, amount, day: TODAY, requestId: randomUUID(), viewDay: TODAY }));
    expect(await send("60")).toMatchObject({ ok: true, points: 0, total: 0, progress: { text: "60 of 100 miles.", reached: false } });
    const crossed = await send("50");
    expect(crossed).toMatchObject({ ok: true, points: 10, total: 10, progress: { text: "110 of 100 miles. Target reached.", reached: true } });
    if (!crossed.ok) throw new Error(crossed.reason);
    expect(crossed.name).toMatch(/^Fake miles .*, 50 miles$/);

    expect(await undoEntry(null, form({ entryId: crossed.entryId, requestId: randomUUID(), viewDay: TODAY })))
      .toEqual({ ok: true, total: 0 });
    expect(await send("40")).toMatchObject({ ok: true, points: 10, total: 10 });
    // The cookie decides whose rows these are.
    expect(await total(me)).toBe(10);
  });

  it("does not let a PAX undo the award itself", async () => {
    const me = await newPax();
    const id = await counter({ target: 10 });
    const r = must(await add(me, id, 10));
    expect(await undo(me, r.award!.id)).toEqual({ ok: false, reason: "That entry is not here." });
    expect(await total(me)).toBe(10);
  });

  it("an organizer's void of the award sticks, and an organizer's void of an amount takes the award too", async () => {
    const me = await newPax();
    const id = await counter({ target: 100 });
    const r = must(await add(me, id, 100));
    const byOrganizer = (entryId: string) =>
      voidEntry(db, { entryId, actor: ORGANIZER, source: "organizer", requestId: randomUUID(), note: "Fake reason", then: settleProgress }, NOW);
    must(await byOrganizer(r.award!.id));
    expect(await total(me)).toBe(0);
    expect(await add(me, id, 5)).toMatchObject({ ok: true, awarded: false });
    expect(await total(me)).toBe(0);

    const other = await newPax();
    const big = must(await add(other, id, 100));
    must(await byOrganizer(big.entry.id));
    expect(await total(other)).toBe(0);
  });

  it("lands with the void or not at all", async () => {
    const me = await newPax();
    const id = await counter({ target: 10 });
    const r = must(await add(me, id, 10));
    const failing = voidEntry(
      db,
      {
        entryId: r.entry.id, actor: `pax:${me}`, source: "pax", requestId: randomUUID(), onlyOwn: { paxId: me },
        then: async (tx, voided) => {
          await settleProgress(tx, voided);
          throw new Error("fake failure after the void");
        },
      },
      NOW,
    );
    await expect(failing).rejects.toThrow("fake failure after the void");
    expect(await db.$count(ledgerEntry, eq(ledgerEntry.voidsId, r.entry.id))).toBe(0);
    expect(await liveAwards(me, id)).toHaveLength(1);
    expect(await total(me)).toBe(10);
  });
});

describe("the days a PAX may log", () => {
  it("takes an amount on the counter's last day and pays on it, and refuses the day after", async () => {
    const me = await newPax();
    const id = await counter({ target: 10, endsOn: OLDEST });
    expect(await add(me, id, 5, { day: "2034-02-15" })).toEqual({ ok: false, reason: "That date is outside this challenge." });
    const r = must(await add(me, id, 10, { day: OLDEST }));
    expect(r.award).toMatchObject({ activityDate: OLDEST, points: 10 });
  });

  it("takes the season's first day, refuses after the last loggable day, and lets an organizer log it", async () => {
    const me = await newPax();
    const id = await counter({ target: 100 });
    must(await add(me, id, 5, { day: SEASON_START }));
    expect(await add(me, id, 5, { day: "2034-03-30" }, AFTER_CLOSE)).toEqual({ ok: false, reason: LOGGING_CLOSED });
    must(await add(me, id, 5, { day: "2034-03-30", source: "organizer", actor: ORGANIZER }, AFTER_CLOSE));
    expect(await add(me, id, 5, { day: "2034-02-21" })).toEqual({ ok: false, reason: "Pick a date." });
  });

  it("lets a PAX undo an amount from an early day, and not once logging has closed", async () => {
    const me = await newPax();
    const id = await counter({ target: 100 });
    const r = must(await add(me, id, 5, { day: SEASON_START }));
    expect(await undo(me, r.entry.id, AFTER_CLOSE)).toEqual({ ok: false, reason: UNDO_CLOSED });
    must(await undo(me, r.entry.id, NOW));
  });
});

describe("what the PAX sees", () => {
  it("shows the counter with how much is added, never used up, and the amounts in their history", async () => {
    const me = await newPax();
    const id = await counter({ points: 10, target: 100 });
    must(await add(me, id, 37.5));
    const view = await loadLogView(db, me, NOW);
    if (view.state !== "open") throw new Error("expected open");
    const line = view.lines.find((l) => l.id === id);
    expect(line).toMatchObject({ kind: "counter", unit: "miles", soFar: 37.5 });
    expect(lineOn(line!, TODAY)).toMatchObject({ target: 100, points: 10 });
    must(await add(me, id, 70));
    const after = await loadLogView(db, me, NOW);
    if (after.state !== "open") throw new Error("expected open");
    const done = after.lines.find((l) => l.id === id)!;
    expect(done.soFar).toBe(107.5);
    expect(isLoggedOut(lineOn(done, TODAY)!, after.live, TODAY, after.aos, "")).toBe(false);

    const history = await loadHistory(db, me, NOW);
    const mine = history?.rows.filter((r) => r.name.startsWith("Fake miles"));
    expect(mine?.map((r) => [r.amount, r.points, r.canUndo])).toEqual(
      expect.arrayContaining([
        ["37.5 miles", 0, true],
        ["70 miles", 0, true],
        [null, 10, false],
      ]),
    );
    expect(mine?.find((r) => r.points === 10)?.name).toMatch(/, target reached$/);
  });
});

describe("a counter's target in force", () => {
  const price = (activityId: string, target: number, effectiveFrom = TOMORROW, points = 10) =>
    addRule(db, { activityId, points, capCount: 1, capPeriod: "season", effectiveFrom, target, actor: ORGANIZER }, NOW);
  const refused = (reason: string) => ({ ok: false, reason });
  const targets = async (id: string) =>
    (await db.select().from(activityRule).where(eq(activityRule.activityId, id)).orderBy(activityRule.version)).map((x) => [x.target, x.effectiveFrom]);
  // The counter starts at 100 on January 1, the season's first day.
  const STAYS_AT_100 = "That would lower the target on February 21. Pick a target of at least 100 miles.";

  it("may go up once PAX have logged, never down, and a voided amount counts as logged", async () => {
    const id = await counter({ target: 100 });
    const me = await newPax();
    must(await undo(me, must(await add(me, id, 5)).entry.id));
    expect(await price(id, 99)).toEqual(refused(STAYS_AT_100));
    must(await price(id, 100));
    must(await price(id, 150));
    expect(await targets(id)).toEqual([[100, "2034-01-01"], [100, TOMORROW], [150, TOMORROW]]);
  });

  it("refuses a raise that a price scheduled later would undo, once PAX have logged", async () => {
    const id = await counter({ target: 100 });
    must(await add(await newPax(), id, 5));
    must(await price(id, 150, "2034-03-01"));
    // From tomorrow 200, then 150 on March 1: a PAX at 160 would not be paid, and one paid at 200 would lose it at 190.
    expect(await price(id, 200)).toEqual(
      refused("That would lower the target on March 1. Pick a target of at most 150 miles, or start it on March 1."),
    );
    must(await price(id, 150));
    must(await price(id, 200, "2034-03-01"));
    expect(await targets(id)).toEqual([[100, "2034-01-01"], [150, "2034-03-01"], [150, TOMORROW], [200, "2034-03-01"]]);
  });

  it("refuses a lower target scheduled after a raise, and offers to replace the raise before it starts", async () => {
    const id = await counter({ target: 100 });
    must(await add(await newPax(), id, 5));
    must(await price(id, 150));
    expect(await price(id, 120, "2034-02-25")).toEqual(
      refused("That would lower the target on February 25. Pick a target of at least 150 miles, or start it on February 21."),
    );
    // Starting on the raise's own day replaces it, so no day goes down.
    must(await price(id, 120));
  });

  it("refuses a lower target from tomorrow before anyone logs, and offers the first day instead", async () => {
    const id = await counter({ points: 10, target: 100 });
    // From tomorrow 50: a PAX at 80 would not be paid until they log again,
    // and an award paid at 100 would be voided by an undo that leaves 80.
    expect(await price(id, 50)).toEqual(
      refused("That would lower the target on February 21. Pick a target of at least 100 miles, or start it on January 1."),
    );
    // Replaced from the first day, 50 is the target every day, and the amount that reaches it pays.
    must(await price(id, 50, "2034-01-01"));
    const me = await newPax();
    expect(await add(me, id, 30, { day: OLDEST })).toMatchObject({ ok: true, awarded: false, soFar: 30, target: 50 });
    expect(await add(me, id, 50)).toMatchObject({ ok: true, awarded: true, soFar: 80, target: 50 });
    expect(await total(me)).toBe(10);
  });

  it("measures a later price against the target that replaced the first one, not the one it replaced", async () => {
    const id = await counter({ points: 10, target: 100 });
    // Before launch the organizer replaces 100 with 50 from the first day.
    must(await price(id, 50, "2034-01-01"));
    must(await add(await newPax(), id, 5));
    // New points at the same 50 from tomorrow: 100 is used on no day, so it does not count.
    must(await price(id, 50, TOMORROW, 12));
    expect(await price(id, 40, "2034-03-01")).toEqual(
      refused("That would lower the target on March 1. Pick a target of at least 50 miles."),
    );
  });

  it("says the same in the editor's own check, before anything is sent", () => {
    const versions = [
      { version: 1, effectiveFrom: "2034-01-01", target: 100 },
      { version: 2, effectiveFrom: "2034-03-01", target: 150 },
    ];
    const season = { startsOn: "2034-01-01", endsOn: "2034-03-31" };
    expect(targetDropProblem(versions, { effectiveFrom: TOMORROW, target: 200 }, season, TOMORROW, "miles")).toBe(
      "That would lower the target on March 1. Pick a target of at most 150 miles, or start it on March 1.",
    );
    expect(targetDropProblem(versions, { effectiveFrom: TOMORROW, target: 50 }, season, TOMORROW, "miles")).toBe(STAYS_AT_100);
    expect(targetDropProblem(versions, { effectiveFrom: TOMORROW, target: 50 }, season, "2034-01-01", "miles")).toBe(
      "That would lower the target on February 21. Pick a target of at least 100 miles, or start it on January 1.",
    );
    expect(targetDropProblem(versions, { effectiveFrom: TOMORROW, target: 120 }, season, TOMORROW, "miles")).toBeNull();
    expect(targetDropProblem(versions, { effectiveFrom: "2034-01-01", target: 50 }, season, "2034-01-01", "miles")).toBeNull();
  });

  it("is refused through the editor's action too", async () => {
    const id = await counter({ target: 100 });
    must(await add(await newPax(), id, 5));
    const send = (target: string) =>
      saveSpecialAction(null, form({ requestId: randomUUID(), activityId: id, points: "10", capCount: "1", capPeriod: "season", effectiveFrom: TOMORROW, target, kind: "counter" }));
    expect(await send("60")).toEqual(refused(STAYS_AT_100));
    expect(await send("120")).toEqual({ ok: true, id });
  });

  it("raised: an award already paid stays until the sum drops below the target it was paid at, and a new one needs the new target", async () => {
    const id = await counter({ points: 10, target: 100 });
    const me = await newPax();
    must(await add(me, id, 100));
    const extra = must(await add(me, id, 10));
    must(await price(id, 150));

    // The next day the target is 150. 110 is below it, but the award was paid at 100.
    must(await undo(me, extra.entry.id, NEXT_DAY));
    expect(await liveAwards(me, id)).toHaveLength(1);
    expect(await total(me)).toBe(10);

    // Below 100 it goes, and crossing again needs the 150 in force on the day.
    const big = (await db.select().from(ledgerEntry).where(and(eq(ledgerEntry.paxId, me), eq(ledgerEntry.quantity, 100))))[0];
    must(await undo(me, big.id, NEXT_DAY));
    expect(await total(me)).toBe(0);
    expect(await add(me, id, 100, { day: TOMORROW }, NEXT_DAY)).toMatchObject({ ok: true, awarded: false, soFar: 100, target: 150 });
    expect(await add(me, id, 50, { day: TOMORROW }, NEXT_DAY)).toMatchObject({ ok: true, awarded: true, soFar: 150 });
    expect(await total(me)).toBe(10);
  });
});

describe("the editor's points form", () => {
  it("refuses points sent for a type that is no longer the saved one", async () => {
    const id = must(await createActivity(db, {
      seasonId: SEASON, name: `Fake stale type ${randomUUID().slice(0, 8)}`, hint: "", noteRequired: false, startsOn: null, endsOn: null, actor: ORGANIZER,
    }, NOW)).id;
    must(await setKind(db, { activityId: id, kind: "counter", unit: "miles", actor: ORGANIZER }));
    // A page opened while it was one tap sends one-tap points.
    const stale = form({ requestId: randomUUID(), activityId: id, points: "5", capCount: "1", capPeriod: "season", effectiveFrom: TODAY, kind: "claim" });
    expect(await saveSpecialAction(null, stale)).toEqual({ ok: false, reason: TYPE_CHANGED });
    expect(await db.$count(activityRule, eq(activityRule.activityId, id))).toBe(0);
    const fresh = form({ requestId: randomUUID(), activityId: id, points: "5", capCount: "1", capPeriod: "season", effectiveFrom: TODAY, target: "100", kind: "counter" });
    expect(await saveSpecialAction(null, fresh)).toEqual({ ok: true, id });
  });
});

describe("a press sent again", () => {
  it("reports the award the crossing amount wrote", async () => {
    const me = await newPax();
    const id = await counter({ points: 10, target: 100 });
    must(await add(me, id, 60));
    const requestId = randomUUID();
    expect(await add(me, id, 40, { requestId })).toMatchObject({ ok: true, awarded: true, repeated: false });
    expect(await add(me, id, 40, { requestId })).toMatchObject({ ok: true, awarded: true, repeated: true, soFar: 100 });
    // A later amount's retry did not write the award.
    const later = randomUUID();
    must(await add(me, id, 5, { requestId: later }));
    expect(await add(me, id, 5, { requestId: later })).toMatchObject({ ok: true, awarded: false, repeated: true });
  });

  it("shows the points and Target reached on /log", async () => {
    await signedIn();
    const id = await counter({ points: 10, target: 100 });
    const send = (amount: string, requestId: string) =>
      logProgress(null, form({ activityId: id, amount, day: TODAY, requestId, viewDay: TODAY }));
    const requestId = randomUUID();
    const first = await send("100", requestId);
    expect(await send("100", requestId)).toEqual({ ...first, repeated: true });
    expect(first).toMatchObject({ points: 10, progress: { text: "100 of 100 miles. Target reached." } });
  });
});

describe("the amount box", () => {
  it.each([
    [".5", 0.5],
    ["5.", 5],
    [" 2.50 ", 2.5],
    ["000.25", 0.25],
  ])("takes %j as %d on /log", async (amount, n) => {
    const me = await signedIn();
    const id = await counter();
    must(await logProgress(null, form({ activityId: id, amount, day: TODAY, requestId: randomUUID(), viewDay: TODAY })));
    const [row] = await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, me));
    expect(row.quantity).toBe(n);
  });

  it("reads the box the same in the browser", () => {
    expect([".5", "5.", "12.25", "100000"].map(amountOf)).toEqual([0.5, 5, 12.25, 100000]);
    expect([".", "", "0", ".0", "0.", "1.234", "1,5", "1e2", "-1", "1234567", ". 5"].map(amountOf)).toEqual(Array(11).fill(null));
  });
});

describe("the words", () => {
  it("agree with the number before the unit", () => {
    expect(amountWithUnit(1, "miles")).toBe("1 mile");
    expect(amountWithUnit(2, "miles")).toBe("2 miles");
    expect(amountWithUnit(1.5, "miles")).toBe("1.5 miles");
    expect(amountWithUnit(1, "inches")).toBe("1 inch");
    expect(amountWithUnit(1, "boxes")).toBe("1 box");
    expect(amountWithUnit(1, "burpees")).toBe("1 burpee");
    expect(amountWithUnit(1, "lunges")).toBe("1 lunge");
    // As typed when it does not end in a plain s.
    expect(amountWithUnit(1, "burpee box jump-over")).toBe("1 burpee box jump-over");
    expect(amountWithUnit(1, "press")).toBe("1 press");
    expect(amountWithUnit(100000, "miles")).toBe("100,000 miles");
    expect(lowerFirst(countText({ kind: "counter", unit: "miles", target: 1, capCount: 1, capPeriod: "season", perAo: false, seasonCap: null })))
      .toBe("once you reach 1 mile");
    expect(lowerFirst(countText({ kind: "claim", unit: null, target: null, capCount: 1, capPeriod: "season", perAo: false, seasonCap: null })))
      .toBe("once this season");
  });

  it("say 1 mile in the notice and the refusal", async () => {
    await signedIn();
    const id = await counter({ target: 1 });
    expect(await logProgress(null, form({ activityId: id, amount: "1", day: TODAY, requestId: randomUUID(), viewDay: TODAY })))
      .toMatchObject({ ok: true, name: expect.stringMatching(/, 1 mile$/) as string, progress: { text: "1 of 1 mile. Target reached." } });
    expect(await add(await newPax(), id, 2)).toEqual({ ok: false, reason: "Enter at most 1 mile at a time." });
  });

  it("keep Target reached in the notice for an amount added past the target, as on the line", async () => {
    await signedIn();
    const id = await counter({ points: 10, target: 100 });
    const send = (amount: string) =>
      logProgress(null, form({ activityId: id, amount, day: TODAY, requestId: randomUUID(), viewDay: TODAY }));
    must(await send("60"));
    must(await send("50"));
    expect(await send("37.5")).toMatchObject({ ok: true, points: 0, progress: { text: "147.5 of 100 miles. Target reached.", reached: true } });
  });

  it("say an organizer removed the award, on the line and in the notice", async () => {
    const me = await signedIn();
    const id = await counter({ points: 10, target: 100 });
    const crossed = must(await add(me, id, 100));
    must(await voidEntry(db, { entryId: crossed.award!.id, actor: ORGANIZER, source: "organizer", requestId: randomUUID(), note: "Fake reason", then: settleProgress }, NOW));

    const view = await loadLogView(db, me, NOW);
    if (view.state !== "open") throw new Error("expected open");
    expect(view.lines.find((l) => l.id === id)).toMatchObject({ soFar: 100, awardRemoved: true });
    expect(await logProgress(null, form({ activityId: id, amount: "5", day: TODAY, requestId: randomUUID(), viewDay: TODAY })))
      .toMatchObject({ ok: true, points: 0, progress: { text: `105 of 100 miles. Target reached. ${AWARD_REMOVED}`, removed: true } });

    // Another PAX on the same counter still has theirs.
    const other = await newPax();
    must(await add(other, id, 100));
    const theirs = await loadLogView(db, other, NOW);
    if (theirs.state !== "open") throw new Error("expected open");
    expect(theirs.lines.find((l) => l.id === id)).toMatchObject({ awardRemoved: false });
  });
});

describe("the order of history", () => {
  it("puts each award right above the amount that earned it, on /me and the organizer page, every time", async () => {
    // Ids are random, so one PAX could pass by luck. Eight cannot, but 1 in 256.
    for (let i = 0; i < 8; i++) {
      const me = await newPax();
      const id = await counter({ points: 10, target: 100 });
      must(await add(me, id, 60));
      must(await add(me, id, 50));
      must(await add(me, id, 37.5));
      const mine = (await loadHistory(db, me, NOW))!.rows.filter((r) => r.name.startsWith("Fake miles"));
      expect(mine.map((r) => r.amount ?? r.name.replace(/^.*, /, ""))).toEqual(["37.5 miles", "target reached", "50 miles", "60 miles"]);
      const theirs = await loadPaxHistory(db, me, SEASON);
      expect(theirs.map((r) => r.label.replace(/^.*, /, ""))).toEqual(["37.5 miles", "target reached", "50 miles", "60 miles"]);
    }
  });

  it("puts the system's undo of the award right above the undo that caused it", async () => {
    for (let i = 0; i < 8; i++) {
      const me = await newPax();
      const id = await counter({ points: 10, target: 100 });
      const crossing = must(await add(me, id, 100));
      must(await undo(me, crossing.entry.id));
      const rows = await loadPaxHistory(db, me, SEASON);
      expect(rows.map((r) => [r.kind, r.who])).toEqual([
        ["void", "the system"],
        ["void", "the PAX"],
        ["credit", "the system"],
        ["progress", "the PAX"],
      ]);
    }
  });
});

describe("an organizer", () => {
  it("voids an amount through the PAX page, and the award below the target goes with it", async () => {
    const me = await newPax();
    const id = await counter({ points: 10, target: 100 });
    must(await add(me, id, 60));
    const crossing = must(await add(me, id, 50));
    expect(await total(me)).toBe(10);
    expect(await organizer.voidAction(null, form({ entryId: crossing.entry.id, reason: "Fake miscount", requestId: randomUUID() })))
      .toEqual({ ok: true });
    expect(await liveAwards(me, id)).toHaveLength(0);
    expect(await total(me)).toBe(0);
  });

  it("logs an amount for a PAX on any day of the season, with the same checks and the award", async () => {
    const me = await newPax();
    const id = await counter({ points: 10, target: 100 });
    const send = (fields: Record<string, string>) =>
      organizer.logForPaxAction(null, form({ paxId: me, activityId: id, aoId: "", day: "2034-01-05", note: "", requestId: randomUUID(), ...fields }));

    expect(await send({ amount: "" })).toEqual({ ok: false, reason: "Log an amount for this one." });
    expect(await send({ amount: "0" })).toEqual({ ok: false, reason: "Enter an amount above 0, like 3 or 2.5." });
    expect(await send({ amount: "101" })).toEqual({ ok: false, reason: "Enter at most 100 miles at a time." });
    expect(await send({ amount: "5", day: "2034-02-21" })).toEqual({ ok: false, reason: "Pick a date." });
    expect(await rowsOf(me)).toBe(0);

    // Older than a PAX may log, and it crosses the target.
    expect(await send({ amount: "60" })).toEqual({ ok: true });
    const requestId = randomUUID();
    expect(await send({ amount: "40.5", requestId })).toEqual({ ok: true });
    // The same press again writes nothing more.
    expect(await send({ amount: "40.5", requestId })).toEqual({ ok: true });
    expect(await rowsOf(me)).toBe(3);
    expect(await total(me)).toBe(10);
    const rows = await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, me));
    expect(rows.filter((r) => r.kind === "progress").map((r) => [r.quantity, r.source, r.actor, r.activityDate])).toEqual(
      expect.arrayContaining([
        [60, "organizer", ORGANIZER, "2034-01-05"],
        [40.5, "organizer", ORGANIZER, "2034-01-05"],
      ]),
    );
    expect(rows.find((r) => r.kind === "credit")).toMatchObject({ source: "evaluator", points: 10, activityDate: "2034-01-05" });
  });

  it("does not call a repeated amount saved when it was changed first", async () => {
    const me = await newPax();
    const [id, other] = [await counter({ points: 10, target: 100 }), await counter({ points: 10, target: 100 })];
    const tap = must(
      await createActivity(
        db,
        {
          seasonId: SEASON, name: `Fake tap ${randomUUID().slice(0, 8)}`, hint: "", noteRequired: false, startsOn: null, endsOn: null,
          actor: ORGANIZER, kind: "claim", rule: { points: 2, capCount: 1, capPeriod: "season" },
        },
        NOW,
      ),
    ).id;
    must(await publish(db, { activityId: tap, actor: ORGANIZER }));
    const fields = { paxId: me, activityId: id, aoId: "", day: "2034-01-05", note: "", amount: "5", requestId: randomUUID() };
    const send = (change: Record<string, string> = {}) => organizer.logForPaxAction(null, form({ ...fields, ...change }));
    const rows = () => db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, me));
    expect(await send()).toEqual({ ok: true });
    const before = await rows();
    const changes: Record<string, string>[] = [
      { amount: "7" },
      { day: "2034-01-06" },
      { note: "Fake note" },
      { activityId: other },
      { amount: "" },
      { activityId: tap, amount: "" },
    ];
    for (const change of changes) expect({ change, ...(await send(change)) }).toMatchObject({ change, ok: false, savedBefore: true });
    expect(await send()).toEqual({ ok: true });
    expect(await rows()).toEqual(before);

    // The other way round: a one-tap line first, an amount second.
    const requestId = randomUUID();
    expect(await send({ activityId: tap, amount: "", requestId })).toEqual({ ok: true });
    expect(await send({ requestId })).toMatchObject({ ok: false, savedBefore: true });
    expect(await rowsOf(me)).toBe(2);
  });
});

describe("a counter with a daily limit", () => {
  /** Three days at 100 a day: February 18 to 20, and today is the 20th. */
  async function daily({ limit = 100 }: { limit?: number | null } = {}) {
    const { id } = must(
      await createActivity(
        db,
        {
          seasonId: SEASON, name: `Fake daily ${randomUUID().slice(0, 8)}`, hint: "", noteRequired: false,
          startsOn: "2034-02-18", endsOn: "2034-02-20", actor: ORGANIZER, kind: "counter", unit: "reps",
          rule: { points: 10, capCount: 1, capPeriod: "season", target: 300 },
        },
        NOW,
      ),
    );
    must(await publish(db, { activityId: id, actor: ORGANIZER }));
    if (limit !== null) must(await setDailyLimit(db, { activityId: id, limit, actor: ORGANIZER }));
    return id;
  }
  const lineOf = async (paxId: string, id: string) => {
    const view = await loadLogView(db, paxId, NOW);
    if (view.state !== "open") throw new Error("expected open");
    return view.lines.find((l) => l.id === id)!;
  };

  it("does not carry extra to another day, and pays only when every day is done", async () => {
    const [me, id] = [await newPax(), await daily()];
    // 60 and 90 on one day is 150, and 100 of it counts.
    must(await add(me, id, 60, { day: "2034-02-18" }));
    expect(must(await add(me, id, 90, { day: "2034-02-18" })).soFar).toBe(100);
    expect(must(await add(me, id, 100, { day: "2034-02-19" })).soFar).toBe(200);
    expect(must(await add(me, id, 99)).soFar).toBe(299);
    expect(await total(me)).toBe(0);
    expect(must(await add(me, id, 1))).toMatchObject({ soFar: 300, awarded: true });
    expect(await total(me)).toBe(10);
    expect(await lineOf(me, id)).toMatchObject({ soFar: 300, dailyLimit: 100 });
  });

  it("finishes a day with just what it still needs, and undoing that leaves what was there", async () => {
    const [me, id] = [await newPax(), await daily()];
    must(await add(me, id, 60.5));
    const rest = must(await addProgress(db, { paxId: me, activityId: id, amount: "rest", day: TODAY, source: "pax", actor: `pax:${me}`, requestId: randomUUID() }, NOW));
    expect(rest.entry.quantity).toBe(39.5);
    expect((await lineOf(me, id)).amounts).toEqual([{ day: TODAY, amount: 100, undoId: rest.entry.id }]);
    const before = await rowsOf(me);
    expect(await addProgress(db, { paxId: me, activityId: id, amount: "rest", day: TODAY, source: "pax", actor: `pax:${me}`, requestId: randomUUID() }, NOW)).toMatchObject({ ok: false });
    expect(await rowsOf(me)).toBe(before);
    must(await undo(me, rest.entry.id));
    expect((await lineOf(me, id)).amounts).toMatchObject([{ day: TODAY, amount: 60.5 }]);
  });

  it("takes the points back when an undo leaves a day short, though the other days have extra", async () => {
    const [me, id] = [await newPax(), await daily()];
    for (const day of ["2034-02-18", "2034-02-19"]) for (const n of [100, 100]) must(await add(me, id, n, { day }));
    const last = must(await add(me, id, 100));
    expect(await total(me)).toBe(10);
    must(await undo(me, last.entry.id));
    expect(await total(me)).toBe(0);
  });

  it("offers to undo only an amount the PAX added, not an organizer's", async () => {
    const [me, id] = [await newPax(), await daily()];
    const own = must(await add(me, id, 40));
    must(await add(me, id, 60, { source: "organizer", actor: ORGANIZER }));
    must(await add(me, id, 100, { day: "2034-02-19", source: "organizer", actor: ORGANIZER }));
    expect((await lineOf(me, id)).amounts).toEqual([
      { day: "2034-02-19", amount: 100, undoId: null },
      { day: TODAY, amount: 100, undoId: own.entry.id },
    ]);
  });

  it("refuses more than a day holds, and writes nothing", async () => {
    const [me, id] = [await newPax(), await daily()];
    expect(await add(me, id, 101)).toEqual({ ok: false, reason: "Only 100 reps count each day. Enter that or less." });
    expect(await rowsOf(me)).toBe(0);
  });

  it("applies to days logged before it was set, and leaves their rows alone", async () => {
    const [me, id] = [await newPax(), await daily({ limit: null })];
    must(await add(me, id, 250, { day: "2034-02-18" }));
    expect((await lineOf(me, id)).soFar).toBe(250);
    const rows = () => db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, me));
    const before = await rows();
    must(await setDailyLimit(db, { activityId: id, limit: 100, actor: ORGANIZER }));
    expect(await rows()).toEqual(before);
    expect((await lineOf(me, id)).soFar).toBe(100);
  });

  it("cannot be set where the target is out of reach, on a one-tap line, or once a PAX was paid", async () => {
    const id = await daily({ limit: null });
    expect(await setDailyLimit(db, { activityId: id, limit: 99, actor: ORGANIZER })).toEqual({
      ok: false, reason: "At 99 reps a day, 3 days reach 297 at most, below the target.",
    });
    const me = await newPax();
    must(await add(me, id, 300));
    expect(await setDailyLimit(db, { activityId: id, limit: 100, actor: ORGANIZER })).toEqual({ ok: false, reason: DAILY_LIMIT_PAID });
    const [{ dailyLimit }] = await db.select({ dailyLimit: activity.dailyLimit }).from(activity).where(eq(activity.id, id));
    expect(dailyLimit).toBeNull();
  });
});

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

const { logProgress, undoEntry } = await import("@/app/log/actions");
const { reissueLink, signInPhone } = await import("@/app/lib/pax-session");
const { notVoided, totals, voidEntry } = await import("@/app/lib/ledger");
const { addProgress, settleProgress } = await import("@/app/lib/progress");
const { addRule, createActivity, publish, setKind } = await import("@/app/lib/specials");
const { NO_TARGET_ON_TAP, TARGET_MESSAGE, TYPE_LOCKED, UNIT_MESSAGE } = await import("@/app/lib/special-checks");
const { loadHistory, loadLogView } = await import("@/app/lib/log-view");
const { isLoggedOut } = await import("@/app/lib/log-lines");

const db = getDb();
const tag = randomUUID().slice(0, 8);
// Far from every other test file's season, so it is the current one at NOW.
const SEASON = "PRG";
const NOW = new Date("2034-02-20T18:00:00Z");
const TODAY = "2034-02-20";
const NEXT_DAY = new Date("2034-02-21T18:00:00Z");
// The oldest day a PAX may log at NOW: seven dates including today.
const OLDEST = "2034-02-14";
const ORGANIZER = "org:prg-organizer";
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
    expect(await send("60")).toMatchObject({ ok: true, points: 0, total: 0, progress: { text: "60 of 100 miles", reached: false } });
    const crossed = await send("50");
    expect(crossed).toMatchObject({ ok: true, points: 10, total: 10, progress: { text: "110 of 100 miles", reached: true } });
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

describe("the last day of the window", () => {
  it("takes an amount on the counter's last day and pays on it, and refuses the day after", async () => {
    const me = await newPax();
    const id = await counter({ target: 10, endsOn: OLDEST });
    expect(await add(me, id, 5, { day: "2034-02-15" })).toEqual({ ok: false, reason: "That date is outside this challenge." });
    const r = must(await add(me, id, 10, { day: OLDEST }));
    expect(r.award).toMatchObject({ activityDate: OLDEST, points: 10 });
  });

  it("takes the oldest day a PAX may log, refuses the day before, and lets an organizer log it", async () => {
    const me = await newPax();
    const id = await counter({ target: 100 });
    must(await add(me, id, 5, { day: OLDEST }));
    expect(await add(me, id, 5, { day: "2034-02-13" })).toEqual({
      ok: false,
      reason: "You can log the last 7 days. Ask an organizer for older dates.",
    });
    must(await add(me, id, 5, { day: "2034-02-13", source: "organizer", actor: ORGANIZER }));
    expect(await add(me, id, 5, { day: "2034-02-21" })).toEqual({ ok: false, reason: "Pick a date." });
  });

  it("lets a PAX undo an amount while its day is in the window, and not after", async () => {
    const me = await newPax();
    const id = await counter({ target: 100 });
    const r = must(await add(me, id, 5, { day: OLDEST }));
    expect(await undo(me, r.entry.id, NEXT_DAY)).toEqual({ ok: false, reason: "Ask an organizer to change older entries." });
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
    expect(line).toMatchObject({ kind: "counter", unit: "miles", target: 100, soFar: 37.5, points: 10 });
    must(await add(me, id, 70));
    const after = await loadLogView(db, me, NOW);
    if (after.state !== "open") throw new Error("expected open");
    const done = after.lines.find((l) => l.id === id)!;
    expect(done.soFar).toBe(107.5);
    expect(isLoggedOut(done, after.live, TODAY, after.aos, "")).toBe(false);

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

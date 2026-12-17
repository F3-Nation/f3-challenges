import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { dayChoices, isUsedUp, capText } from "@/app/lib/log-lines";
import { loadHistory, loadLogView } from "@/app/lib/log-view";
import { getDb } from "@/db/client";
import { activity, activityRule, ao, ledgerEntry, pax, season } from "@/db/schema";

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
const { refresh } = await import("next/cache");

const { logActivity, undoEntry } = await import("@/app/log/actions");
const { reissueLink, signInPhone } = await import("@/app/lib/pax-session");

const db = getDb();
// Starts first, so it is the current season even though other test files add seasons.
const SEASON = "A";
const ACT = "A-post";
const AO1 = "act-ao-1";
const AO2 = "act-ao-2";
const NOW = new Date("2027-01-20T18:00:00Z");
const TODAY = "2027-01-20";

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  Object.entries(fields).forEach(([k, v]) => f.set(k, v));
  return f;
};
const tap = (fields: Record<string, string>) =>
  logActivity(null, form({ activityId: ACT, aoId: AO1, day: TODAY, requestId: randomUUID(), viewDay: TODAY, ...fields }));
const undo = (entryId: string, fields: Record<string, string> = {}) =>
  undoEntry(null, form({ entryId, requestId: randomUUID(), viewDay: TODAY, ...fields }));

async function signedIn(name: string) {
  const id = `act-${randomUUID().slice(0, 8)}`;
  await db.insert(pax).values({ id, name });
  await reissueLink(db, id, "test");
  await signInPhone(db, id);
  return id;
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await db.insert(season).values({
    id: SEASON, name: "Action test", startsOn: "2026-12-01", endsOn: "2027-03-31",
    tiers: [{ name: "Bronze", points: 50 }],
  });
  await db.insert(ao).values([{ id: AO1, name: AO1 }, { id: AO2, name: AO2 }]);
  await db.insert(activity).values({
    id: ACT, seasonId: SEASON, slug: "post", name: "Post at an AO", section: "core", kind: "claim",
    aoKind: "any_post", isPost: true, updatedBy: "test",
  });
  await db.insert(activityRule).values({
    id: `${ACT}-v1`, activityId: ACT, version: 1, points: 1, capPeriod: "day", perAo: true,
    effectiveFrom: "2027-01-01", createdBy: "test",
  });
  await db.update(activity).set({ status: "published" }).where(eq(activity.id, ACT));
});

describe("logActivity and undoEntry", () => {
  it("asks for the personal link when there is no cookie", async () => {
    jar.clear();
    expect(await tap({})).toEqual({ ok: false, reason: "Open your personal link first." });
  });

  it("logs for the PAX in the cookie and ignores a paxId in the form", async () => {
    const me = await signedIn("Fake Me");
    const other = await signedIn("Fake Other");
    await signInPhone(db, me);
    const r = await tap({ paxId: other });
    expect(r).toMatchObject({ ok: true, total: 1, points: 1 });
    const mine = await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, me));
    const theirs = await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, other));
    expect([mine.length, theirs.length]).toEqual([1, 0]);
  });

  it("counts a retry with the same request id once", async () => {
    await signedIn("Fake Retry");
    const requestId = randomUUID();
    const first = await tap({ requestId, aoId: AO2 });
    const again = await tap({ requestId, aoId: AO2 });
    expect(first).toMatchObject({ ok: true, repeated: false, total: 1 });
    expect(again).toMatchObject({ ok: true, repeated: true, total: 1 });
  });

  it("logs, undoes and logs again, then refuses undoing someone else's entry", async () => {
    const me = await signedIn("Fake Undo");
    const first = await tap({});
    if (!first.ok) throw new Error(first.reason);
    expect(await tap({})).toEqual({ ok: false, reason: "Already logged." });

    const undone = await undo(first.entryId);
    expect(undone).toEqual({ ok: true, total: 0 });
    expect(await tap({})).toMatchObject({ ok: true, total: 1 });

    await signedIn("Fake Stranger");
    const refused = await undo(first.entryId);
    expect(refused).toEqual({ ok: false, reason: "That entry is not here." });
    await signInPhone(db, me);
  });

  it("refuses a log from a page drawn yesterday and writes no row", async () => {
    const me = await signedIn("Fake Stale");
    vi.mocked(refresh).mockClear();
    expect(await tap({ day: "2027-01-19", viewDay: "2027-01-19" })).toEqual({ ok: false, reason: "new-day" });
    expect(await tap({ viewDay: "2027-01-19" })).toEqual({ ok: false, reason: "new-day" });
    expect(await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, me))).toEqual([]);
    // The refusal sends today's view back with it.
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("logs yesterday from a page drawn today", async () => {
    const me = await signedIn("Fake Yesterday");
    expect(await tap({ day: "2027-01-19" })).toMatchObject({ ok: true, day: "2027-01-19", total: 1 });
    const rows = await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, me));
    expect(rows.map((r) => r.activityDate)).toEqual(["2027-01-19"]);
  });

  it("refuses an undo from a page drawn yesterday and leaves the entry", async () => {
    await signedIn("Fake Stale Undo");
    const logged = await tap({});
    if (!logged.ok) throw new Error(logged.reason);
    expect(await undo(logged.entryId, { viewDay: "2027-01-19" })).toEqual({ ok: false, reason: "new-day" });
    expect(await tap({})).toEqual({ ok: false, reason: "Already logged." });
  });

  it("refuses a day older than the log window", async () => {
    await signedIn("Fake Late");
    expect(await tap({ day: "2027-01-10" })).toMatchObject({ ok: false });
  });
});

describe("log view and history", () => {
  it("shows the default AO, the window and the voided row struck through", async () => {
    const me = await signedIn("Fake View");
    const a = await tap({ aoId: AO2, day: "2027-01-19" });
    if (!a.ok) throw new Error(a.reason);
    await tap({ aoId: AO1 });
    await undo(a.entryId);

    const view = await loadLogView(db, me, NOW);
    if (view.state !== "open") throw new Error("expected open");
    expect(view.defaultAoId).toBe(AO1);
    expect(view.total).toBe(1);
    expect(view.days.map((d) => d.day)).toEqual(
      ["2027-01-20", "2027-01-19", "2027-01-18", "2027-01-17", "2027-01-16", "2027-01-15", "2027-01-14"],
    );
    expect(view.days[0].label).toMatch(/^Today, Wed/);
    expect(view.live).toEqual([{ activityId: ACT, aoId: AO1, day: TODAY }]);

    const history = await loadHistory(db, me, NOW);
    expect(history?.rows.map((r) => [r.day, r.voidedBy, r.canUndo])).toEqual([
      [TODAY, null, true],
      ["2027-01-19", "you", false],
    ]);
  });

  it("says when the season has not opened", async () => {
    const me = await signedIn("Fake Early");
    const view = await loadLogView(db, me, new Date("2026-11-20T18:00:00Z"));
    expect(view).toEqual({
      state: "closed",
      message: "Opens December 1",
      today: "2026-11-20",
      timezone: "America/Chicago",
    });
  });
});

describe("log-lines", () => {
  const line = { id: "x", capCount: 1, capPeriod: "day" as const, perAo: true, seasonCap: null };
  it("marks a per-AO line used up only for the AO and day that were logged", () => {
    const live = [{ activityId: "x", aoId: "a", day: "2027-01-05" }];
    expect(isUsedUp(line, live, "2027-01-05", "a")).toBe(true);
    expect(isUsedUp(line, live, "2027-01-05", "b")).toBe(false);
    expect(isUsedUp(line, live, "2027-01-06", "a")).toBe(false);
  });
  it("honors a weekly cap and a season cap", () => {
    const week = { ...line, perAo: false, capPeriod: "week" as const, seasonCap: 2 };
    const live = [{ activityId: "x", aoId: null, day: "2027-01-04" }];
    expect(isUsedUp(week, live, "2027-01-09", null)).toBe(true);
    expect(isUsedUp(week, live, "2027-01-11", null)).toBe(false);
    const two = [...live, { activityId: "x", aoId: null, day: "2027-01-12" }];
    expect(isUsedUp(week, two, "2027-01-20", null)).toBe(true);
  });
  it("words caps and days", () => {
    expect(capText(line)).toBe("Once per AO a day");
    expect(capText({ ...line, perAo: false, capCount: 3 })).toBe("3 times a day");
    expect(dayChoices("2027-01-14", "2027-01-20", TODAY)).toHaveLength(7);
  });
});

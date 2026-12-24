import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { adjust } from "@/app/lib/adjust";
import { getBoard } from "@/app/lib/board";
import { credit, totals, voidEntry, type Result } from "@/app/lib/ledger";
import { loadWing } from "@/app/lib/log-view";
import { wingFill } from "@/app/lib/path";
import { loadPaxPage, viewerPoints } from "@/app/lib/pax-view";
import { addProgress } from "@/app/lib/progress";
import { getDb } from "@/db/client";
import { activity, activityRule, ao, pax, paxToken, season } from "@/db/schema";

const db = getDb();
// Planted in every private field. None of it may come out of the loader.
const CANARY = "CANARY";
const F3_USER = 918273645;
const tag = randomUUID().slice(0, 8);
// Dates no other test file uses: a correction goes to the season that holds its day.
const SEASON = "PAXV";
const NOW = new Date("2070-02-20T18:00:00Z");
const DAY = "2070-02-20";
const UNDONE_DAY = "2070-02-11";
const AO = `paxv-${CANARY}-ao`;
const POST = `paxv-${CANARY}-post`;
const Q = `paxv-${CANARY}-q`;
const RUCK = `paxv-${CANARY}-ruck`;

const actor = `org:${CANARY}`;
const request = () => `${CANARY}-${randomUUID()}`;
let n = 0;
async function newPax(name: string, status: "active" | "pending" | "hidden" = "active", f3UserId?: number) {
  const id = `paxv-${tag}-${n++}`;
  await db.insert(pax).values({ id, name: `${name} ${tag}`, status, f3UserId });
  return id;
}

function must(r: Result) {
  if (!r.ok) throw new Error(r.reason);
  return r.entry;
}

async function line(id: string, slug: string, name: string, more: Partial<typeof activity.$inferInsert>, rule: { points: number; target?: number }) {
  await db.insert(activity).values({ id, seasonId: SEASON, slug, name, section: "core", kind: "claim", hint: CANARY, updatedBy: CANARY, ...more });
  await db.insert(activityRule).values({
    id: `${id}-v1`, activityId: id, version: 1, capPeriod: "day", effectiveFrom: "2070-01-01", createdBy: CANARY, ...rule,
  });
  await db.update(activity).set({ status: "published" }).where(eq(activity.id, id));
}

const tap = (paxId: string, activityId: string, day: string, aoId?: string, now = NOW) =>
  credit(db, { paxId, activityId, day, aoId, note: `${CANARY} credit note`, source: "pax", actor, requestId: request() }, now).then(must);

let viewer: string;
let target: string;

beforeAll(async () => {
  await db.insert(season).values({
    id: SEASON, name: "Fake PAX view", startsOn: "2070-01-01", endsOn: "2070-03-31",
    tiers: [{ name: "Bronze", points: 5 }, { name: "Silver", points: 75 }],
  });
  await db.insert(ao).values([
    { id: AO, name: `Fake AO View ${tag}` },
    { id: `${AO}-2`, name: `Fake AO Undone ${tag}` },
  ]);
  await line(POST, "post", "Fake post", { isPost: true, aoKind: "any_post" }, { points: 1 });
  await line(Q, "q", "Fake Q", { aoKind: "any_post" }, { points: 3 });
  await line(RUCK, "ruck", "Fake Ruck", { kind: "counter", unit: "miles" }, { points: 10, target: 3 });

  viewer = await newPax("Fake Viewer");
  target = await newPax("Fake Target", "active", F3_USER);
  await db.insert(paxToken).values({ id: `${CANARY}-${tag}`, paxId: target, kind: "link", tokenHash: `${CANARY}-${tag}`, createdBy: CANARY });

  await tap(viewer, POST, DAY, AO);
  await tap(target, POST, DAY, AO);
  await tap(target, Q, DAY, AO);
  // Three miles reach the counter's target, which pays its award.
  must(await addProgress(db, { paxId: target, activityId: RUCK, amount: 3, day: DAY, note: `${CANARY} amount note`, source: "pax", actor, requestId: request() }, NOW));
  must(await adjust(db, { paxId: target, points: 2, day: DAY, note: `${CANARY} correction reason`, actor, requestId: request() }, NOW));
  const mistake = await tap(target, POST, UNDONE_DAY, `${AO}-2`);
  must(await voidEntry(db, { entryId: mistake.id, actor, source: "organizer", requestId: request(), note: `${CANARY} void reason` }, NOW));
});

describe("another PAX's page", () => {
  it("holds nothing from a private field", async () => {
    const page = await loadPaxPage(db, viewer, target, NOW);
    const sent = JSON.stringify(page);
    expect(sent).not.toContain(CANARY);
    expect(sent).not.toContain(String(F3_USER));
  });

  it("sends exactly these keys, so a new column has to be thought about", async () => {
    const page = (await loadPaxPage(db, viewer, target, NOW))!;
    expect(Object.keys(page).sort()).toEqual(["aoNames", "entries", "id", "name", "points", "rank", "stats", "tier", "tiers"]);
    expect(Object.keys(page.stats).sort()).toEqual(["aos", "fngs", "posts", "qs"]);
    expect(page.entries).toHaveLength(5);
    for (const entry of page.entries) expect(Object.keys(entry).sort()).toEqual(["amount", "aoName", "day", "name", "points"]);
  });

  it("names each entry, and a correction carries only its points", async () => {
    const { entries } = (await loadPaxPage(db, viewer, target, NOW))!;
    expect(entries).toContainEqual({ day: DAY, name: "Correction by an organizer", aoName: null, points: 2, amount: null });
    expect(entries).toContainEqual({ day: DAY, name: "Fake Ruck, target reached", aoName: null, points: 10, amount: null });
    expect(entries).toContainEqual({ day: DAY, name: "Fake Ruck", aoName: null, points: 0, amount: "3 miles" });
    expect(entries).toContainEqual({ day: DAY, name: "Fake post", aoName: `Fake AO View ${tag}`, points: 1, amount: null });
  });

  it("leaves an undone entry out, with its points", async () => {
    const page = (await loadPaxPage(db, viewer, target, NOW))!;
    expect(page.entries.map((e) => e.day)).not.toContain(UNDONE_DAY);
    expect(page.aoNames).toEqual([`Fake AO View ${tag}`]);
    expect(page.points).toBe(1 + 3 + 10 + 2);
  });

  it("agrees with the board, the totals and the stats row", async () => {
    const page = (await loadPaxPage(db, viewer, target, NOW))!;
    const placed = (await getBoard(db, SEASON)).find((r) => r.paxId === target)!;
    expect(page).toMatchObject({ points: placed.points, rank: placed.rank, tier: placed.tier });
    expect((await totals(db, SEASON, [target]))[0].points).toBe(page.points);
    expect(page.stats).toEqual({ posts: 1, qs: 1, aos: 1, fngs: 0 });
    expect(await viewerPoints(db, viewer, NOW)).toBe(1);
  });

  it("gives a PAX with nothing logged no place", async () => {
    const quiet = await newPax("Fake Quiet");
    expect(await loadPaxPage(db, viewer, quiet, NOW)).toMatchObject({ points: 0, rank: null, tier: null, entries: [], aoNames: [] });
  });

  it("shows a total below 0, as their own Me page does", async () => {
    const docked = await newPax("Fake Docked");
    // No correction goes below 0, but an undo after one still can.
    const fix = (points: number) => adjust(db, { paxId: docked, points, day: DAY, note: CANARY, actor, requestId: request() }, NOW).then(must);
    const added = await fix(3);
    await fix(-3);
    must(await voidEntry(db, { entryId: added.id, source: "organizer", actor, note: CANARY, requestId: request() }));
    expect(await loadPaxPage(db, viewer, docked, NOW)).toMatchObject({ points: -3, rank: null, tier: null });
  });

  it("is null when either PAX may not be shown, or they are the same", async () => {
    const waiting = await newPax("Fake Waiting", "pending");
    const hidden = await newPax("Fake Hidden", "hidden");
    for (const [from, to] of [
      [waiting, target],
      [hidden, target],
      [viewer, waiting],
      [viewer, hidden],
      [viewer, `paxv-${tag}-nobody`],
      [`paxv-${tag}-nobody`, target],
      [viewer, viewer],
    ])
      expect(await loadPaxPage(db, from, to, NOW)).toBeNull();
  });

  // Last: it loads the next season.
  it("still shows a finished season when the next one is loaded", async () => {
    await db.insert(season).values({ id: `${SEASON}-next`, name: "Fake next", startsOn: "2071-01-01", endsOn: "2071-03-31", tiers: [] });
    const page = await loadPaxPage(db, viewer, target, new Date("2070-06-01T18:00:00Z"));
    expect(page).toMatchObject({ points: 16, stats: { posts: 1 } });
    expect(page!.entries).toHaveLength(5);
    // The menu's crest is about the same season as the page beside it.
    expect(await loadWing(db, target, new Date("2070-06-01T18:00:00Z"))).toEqual(wingFill(16, page!.tiers));
  });
});

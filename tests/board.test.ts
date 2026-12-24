import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { getBoard } from "@/app/lib/board";
import { credit, totals, voidEntry } from "@/app/lib/ledger";
import { nextTier, tierOf } from "@/app/lib/path";
import { getDb } from "@/db/client";
import { activity, activityRule, ao, pax, season } from "@/db/schema";
import { eq } from "drizzle-orm";

const db = getDb();
const SEASON = "B";
const NOW = new Date("2027-01-20T18:00:00Z");
const TIERS = [
  { name: "Gold", points: 100 },
  { name: "Bronze", points: 50 },
  { name: "Silver", points: 75 },
];

describe("nextTier", () => {
  it.each([
    [0, "Bronze", 50],
    [49, "Bronze", 1],
    [50, "Silver", 25],
    [99, "Gold", 1],
  ])("at %i the next tier is %s, %i away", (points, name, away) => {
    expect(nextTier(points, TIERS)).toMatchObject({ name, away });
  });
  it("has no next tier at 100", () => {
    expect(nextTier(100, TIERS)).toBeNull();
  });
  it("names the tier reached", () => {
    expect([0, 49, 50, 99, 100].map((p) => tierOf(p, TIERS))).toEqual([null, null, "Bronze", "Silver", "Gold"]);
  });
});

describe("getBoard", () => {
  let n = 0;
  const aoId = "board-ao";
  const mk = async (name: string, status: "active" | "pending" | "hidden" = "active") => {
    const id = `board-${++n}-${randomUUID().slice(0, 6)}`;
    await db.insert(pax).values({ id, name, status });
    return id;
  };
  // One activity per point value, so a PAX gets exactly the points a test asks for.
  const give = async (paxId: string, points: number) => {
    const id = `board-act-${++n}`;
    await db.insert(activity).values({ id, seasonId: SEASON, slug: id, name: id, section: "special", kind: "claim", updatedBy: "test" });
    await db.insert(activityRule).values({ id: `${id}-v1`, activityId: id, version: 1, points, capPeriod: "day", effectiveFrom: "2027-01-01", createdBy: "test" });
    await db.update(activity).set({ status: "published" }).where(eq(activity.id, id));
    const r = await credit(
      db,
      { paxId, activityId: id, day: "2027-01-20", source: "pax", actor: `pax:${paxId}`, requestId: randomUUID() },
      NOW,
    );
    if (!r.ok) throw new Error(r.reason);
    return r.entry.id;
  };

  beforeAll(async () => {
    await db.insert(season).values({ id: SEASON, name: "Board test", startsOn: "2027-01-01", endsOn: "2027-03-31", tiers: TIERS });
    await db.insert(ao).values({ id: aoId, name: aoId });
  });

  it("leaves off pending and hidden PAX, and PAX with no points", async () => {
    const shown = await mk("Fake Shown");
    await give(shown, 5);
    const waiting = await mk("Fake Pending", "pending");
    await give(waiting, 9);
    await give(await mk("Fake Hidden", "hidden"), 9);
    await mk("Fake Silent");
    const names = (await getBoard(db, SEASON)).map((r) => r.name);
    expect(names).toContain("Fake Shown");
    expect(names).not.toContain("Fake Pending");
    // Left off for waiting, not for having nothing: their points are there.
    expect((await totals(db, SEASON, [waiting])).at(0)?.points).toBe(9);
    expect(names).not.toContain("Fake Hidden");
    expect(names).not.toContain("Fake Silent");
  });

  it("lets a void cancel its row", async () => {
    const p = await mk("Fake Undone");
    const entry = await give(p, 4);
    expect((await getBoard(db, SEASON)).find((r) => r.name === "Fake Undone")?.points).toBe(4);
    const v = await voidEntry(db, { entryId: entry, actor: `pax:${p}`, source: "pax", requestId: randomUUID() }, NOW);
    expect(v.ok).toBe(true);
    expect((await getBoard(db, SEASON)).find((r) => r.name === "Fake Undone")).toBeUndefined();
  });

  it("gives ties one rank, sorts best first and names the tier", async () => {
    const [a, b, c, d] = [await mk("Fake Zed"), await mk("Fake Amy"), await mk("Fake Bob"), await mk("Fake Cal")];
    await give(a, 60);
    await give(b, 60);
    await give(c, 100);
    await give(d, 58);
    const rows = (await getBoard(db, SEASON)).filter((r) => ["Fake Zed", "Fake Amy", "Fake Bob", "Fake Cal"].includes(r.name));
    expect(rows.map((r) => [r.name, r.points, r.tier])).toEqual([
      ["Fake Bob", 100, "Gold"],
      ["Fake Amy", 60, "Bronze"],
      ["Fake Zed", 60, "Bronze"],
      ["Fake Cal", 58, "Bronze"],
    ]);
    const all = await getBoard(db, SEASON);
    const rank = (name: string) => all.find((r) => r.name === name)?.rank;
    expect(rank("Fake Amy")).toBe(rank("Fake Zed"));
    expect(rank("Fake Cal")).toBe(all.findIndex((r) => r.name === "Fake Cal") + 1);
  });
});

// What one active PAX may see of another. Every column read here is named, and no
// whole ledger or PAX row is selected or spread, so a new column stays private
// until someone adds it on purpose. Never swap any of this for loadHistory.
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db/client";
import { activity, ao, ledgerEntry, pax, type Tier } from "@/db/schema";
import { getBoard } from "./board";
import { newestFirst, notVoided, totals } from "./ledger";
import { amountWithUnit, entryName } from "./log-lines";
import { aosPosted, statsOf } from "./pax-stats";
import { seasonForPax } from "./season";

export type PaxEntry = { day: string; name: string; aoName: string | null; points: number; amount: string | null };
export type PaxPage = {
  id: string;
  name: string;
  points: number;
  /** Null with no points. */
  rank: number | null;
  tier: string | null;
  tiers: Tier[];
  stats: { posts: number; qs: number; aos: number; fngs: number };
  aoNames: string[];
  /** Newest day first. */
  entries: PaxEntry[];
};

/** What one active PAX may see of another. Null when either may not be shown. */
export async function loadPaxPage(db: Db, viewerId: string, targetId: string, now = new Date()): Promise<PaxPage | null> {
  if (viewerId === targetId) return null;
  const people = await db
    .select({ id: pax.id, name: pax.name })
    .from(pax)
    .where(and(inArray(pax.id, [viewerId, targetId]), eq(pax.status, "active")));
  const target = people.find((p) => p.id === targetId);
  if (people.length !== 2 || !target) return null;
  const s = await seasonForPax(db, now);
  if (!s) return null;

  const [rows, board, [sum]] = await Promise.all([
    db
      .select({
        day: ledgerEntry.activityDate,
        kind: ledgerEntry.kind,
        points: ledgerEntry.points,
        quantity: ledgerEntry.quantity,
        aoName: ao.name,
        lineName: activity.name,
        lineKind: activity.kind,
        slug: activity.slug,
        isPost: activity.isPost,
        unit: activity.unit,
      })
      .from(ledgerEntry)
      .leftJoin(activity, eq(activity.id, ledgerEntry.activityId))
      .leftJoin(ao, eq(ao.id, ledgerEntry.aoId))
      .where(
        and(
          eq(ledgerEntry.paxId, targetId),
          eq(ledgerEntry.seasonId, s.id),
          inArray(ledgerEntry.kind, ["credit", "progress", "adjust"]),
          notVoided,
        ),
      )
      .orderBy(desc(ledgerEntry.activityDate), ...newestFirst),
    getBoard(db, s.id),
    totals(db, s.id, [targetId]),
  ]);

  const credits = rows
    .filter((r) => r.kind === "credit")
    .map((r) => ({ isPost: r.isPost ?? false, slug: r.slug, aoName: r.aoName }));
  const placed = board.find((r) => r.paxId === targetId);

  return {
    id: target.id,
    name: target.name,
    // Not from the board, which leaves off a PAX whose corrections took them below 0.
    points: sum?.points ?? 0,
    rank: placed?.rank ?? null,
    tier: placed?.tier ?? null,
    tiers: s.tiers,
    stats: statsOf(credits),
    aoNames: aosPosted(credits),
    entries: rows.map((r) => {
      // The where clause leaves undo rows out. Here so the compiler checks the kinds that are left.
      if (r.kind === "void") throw new Error("A void row reached another PAX's page");
      const correction = r.kind === "adjust";
      return {
        day: r.day,
        name: entryName(r.kind, r.lineName, r.lineKind),
        // A correction says who made it and its points, nothing else.
        aoName: correction ? null : r.aoName,
        points: r.points,
        amount: r.kind === "progress" ? amountWithUnit(r.quantity, r.unit) : null,
      };
    }),
  };
}

/** The viewer's own points in the same season, to say how far apart two PAX are. */
export async function viewerPoints(db: Db, viewerId: string, now = new Date()): Promise<number> {
  const s = await seasonForPax(db, now);
  if (!s) return 0;
  return (await totals(db, s.id, [viewerId])).at(0)?.points ?? 0;
}

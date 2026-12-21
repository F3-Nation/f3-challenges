import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { ledgerEntry, pax, season } from "@/db/schema";
import { tierOf } from "./path";

export type BoardRow = {
  paxId: string;
  name: string;
  points: number;
  /** The highest tier reached, or null. */
  tier: string | null;
  /** Ties share a rank, and the next rank skips: 1, 2, 2, 4. */
  rank: number;
};

/**
 * Active PAX with more than 0 points, best first. A PAX with nothing logged, or
 * whose points were all undone, is left off, so the public board never shows
 * who is on the roster before they log. Pending and hidden PAX are left off.
 */
export async function getBoard(db: Db, seasonId: string): Promise<BoardRow[]> {
  const [s] = await db.select({ tiers: season.tiers }).from(season).where(eq(season.id, seasonId));
  if (!s) return [];
  const total = sql<number>`sum(${ledgerEntry.points})::int`;
  const rows = await db
    .select({ paxId: pax.id, name: pax.name, points: total })
    .from(ledgerEntry)
    .innerJoin(pax, eq(pax.id, ledgerEntry.paxId))
    .where(and(eq(ledgerEntry.seasonId, seasonId), eq(pax.status, "active")))
    .groupBy(pax.id, pax.name)
    .having(sql`${total} > 0`)
    .orderBy(sql`${total} desc`, sql`lower(${pax.name})`);

  let rank = 0;
  return rows.map((r, i) => {
    if (i === 0 || r.points !== rows[i - 1].points) rank = i + 1;
    return { ...r, tier: tierOf(r.points, s.tiers), rank };
  });
}

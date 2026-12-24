// Who a PAX tracks on Board. A list is only ever read for its owner: nothing
// here answers who has pinned someone. The callers pass the viewer from the
// cookie, after activePax().
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db/client";
import { pax, paxPin } from "@/db/schema";

/** The pinned PAX who are active now, oldest pin first. */
export async function loadPins(db: Db, viewerId: string): Promise<{ id: string; name: string }[]> {
  return db
    .select({ id: pax.id, name: pax.name })
    .from(paxPin)
    .innerJoin(pax, eq(pax.id, paxPin.pinnedPaxId))
    .where(and(eq(paxPin.paxId, viewerId), eq(pax.status, "active")))
    .orderBy(asc(paxPin.createdAt), asc(pax.id));
}

const thePin = (viewerId: string, targetId: string) => and(eq(paxPin.paxId, viewerId), eq(paxPin.pinnedPaxId, targetId));

export async function isPinned(db: Db, viewerId: string, targetId: string): Promise<boolean> {
  const rows = await db.select({ id: paxPin.pinnedPaxId }).from(paxPin).where(thePin(viewerId, targetId));
  return rows.length > 0;
}

/**
 * Pins or unpins, for an active viewer. A pin needs an active PAX: false, and
 * nothing written, for anyone else. Unpinning always works, and answers the same
 * whoever it was, so it never tells who is hidden, waiting or unknown.
 */
export async function setPin(db: Db, viewerId: string, targetId: string, on: boolean): Promise<boolean> {
  if (viewerId === targetId) return false;
  return db.transaction(async (tx) => {
    const people = await tx
      .select({ id: pax.id })
      .from(pax)
      .where(and(inArray(pax.id, [viewerId, targetId]), eq(pax.status, "active")));
    if (!people.some((p) => p.id === viewerId)) return false;
    if (on && people.length !== 2) return false;
    if (on) await tx.insert(paxPin).values({ paxId: viewerId, pinnedPaxId: targetId }).onConflictDoNothing();
    else await tx.delete(paxPin).where(thePin(viewerId, targetId));
    return true;
  });
}

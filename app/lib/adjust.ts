import { and, eq, gte, lte } from "drizzle-orm";
import type { Db } from "@/db/client";
import { ledgerEntry, pax, season } from "@/db/schema";
import { isRealDate, localToday } from "./dates";
import { lockPax, totals, type Result } from "./ledger";
import { newId } from "./ids";

export const ADJUST_MAX = 50;

/**
 * An organizer correction: points added or taken away, with a reason. It is a
 * new `adjust` row, so the history keeps both the mistake and the fix. It never
 * takes a total below 0.
 */
export async function adjust(
  db: Db,
  input: {
    paxId: string;
    points: number;
    day: string;
    note: string;
    actor: string;
    requestId: string;
  },
  now = new Date(),
): Promise<Result> {
  if (!Number.isInteger(input.points) || input.points === 0 || Math.abs(input.points) > ADJUST_MAX)
    return { ok: false, reason: `Points must be a whole number from -${ADJUST_MAX} to ${ADJUST_MAX}, not 0.` };
  if (!input.note.trim()) return { ok: false, reason: "Add a reason." };
  if (!isRealDate(input.day)) return { ok: false, reason: "Pick a date." };

  return db.transaction(async (tx) => {
    await lockPax(tx, input.paxId);
    const [who] = await tx.select({ id: pax.id }).from(pax).where(eq(pax.id, input.paxId));
    if (!who) return { ok: false, reason: "That PAX is not here." };
    const [earlier] = await tx.select().from(ledgerEntry).where(eq(ledgerEntry.requestId, input.requestId));
    if (earlier)
      return earlier.paxId === input.paxId
        ? { ok: true, entry: earlier, repeated: true }
        : { ok: false, reason: "That request was already used." };

    const [s] = await tx
      .select()
      .from(season)
      .where(and(lte(season.startsOn, input.day), gte(season.endsOn, input.day)));
    if (!s) return { ok: false, reason: "That date is outside every challenge." };
    if (input.day > localToday(s.timezone, now)) return { ok: false, reason: "Pick a date." };

    if (input.points < 0) {
      const have = (await totals(tx, s.id, [input.paxId])).at(0)?.points ?? 0;
      if (have <= 0) return { ok: false, reason: "There are no points to take away." };
      if (have + input.points < 0)
        return { ok: false, reason: `That would take the total below 0. Take away ${have} or fewer.` };
    }

    const [entry] = await tx
      .insert(ledgerEntry)
      .values({
        id: newId(),
        seasonId: s.id,
        paxId: input.paxId,
        kind: "adjust",
        source: "organizer",
        activityDate: input.day,
        points: input.points,
        note: input.note.trim(),
        actor: input.actor,
        requestId: input.requestId,
      })
      .onConflictDoNothing()
      .returning();
    return entry ? { ok: true, entry, repeated: false } : { ok: false, reason: "Already saved." };
  });
}

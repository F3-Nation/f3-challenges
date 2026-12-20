import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./client";
import { ao } from "./schema";

const DAYS: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

/** One recurring event, as GET /v1/event lists it. Only the fields used. */
export const SeriesEvent = z.object({
  dayOfWeek: z.string().nullable(),
  parents: z.array(z.object({ parentId: z.number() })),
});

/** AO org id to sorted weekdays, 0 = Sunday. Events with no or an unknown dayOfWeek are skipped. */
export function meetingDays(events: z.infer<typeof SeriesEvent>[]): Map<number, number[]> {
  const found = new Map<number, Set<number>>();
  for (const e of events) {
    const day = e.dayOfWeek === null ? undefined : DAYS[e.dayOfWeek.toLowerCase()];
    if (day === undefined) continue;
    for (const { parentId } of e.parents) found.set(parentId, (found.get(parentId) ?? new Set()).add(day));
  }
  return new Map([...found].map(([orgId, days]) => [orgId, [...days].sort((a, b) => a - b)]));
}

/**
 * Sets meets_on from `days` only where it is null, so an organizer's choice,
 * including "any day" (all seven), is never overwritten. Returns counts, never names.
 */
export async function fillMeetingDays(
  db: Db,
  days: Map<number, number[]>,
): Promise<{ filled: number; kept: number; notFound: number }> {
  let filled = 0;
  let kept = 0;
  let notFound = 0;
  for (const [orgId, meetsOn] of days) {
    const done = await db
      .update(ao)
      .set({ meetsOn })
      .where(and(eq(ao.f3OrgId, orgId), isNull(ao.meetsOn)))
      .returning({ id: ao.id });
    if (done.length) {
      filled++;
      continue;
    }
    const [here] = await db.select({ id: ao.id }).from(ao).where(eq(ao.f3OrgId, orgId));
    if (here) kept++;
    else notFound++;
  }
  return { filled, kept, notFound };
}

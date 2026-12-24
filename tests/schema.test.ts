import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { activity, activityRule, pax, paxPin, season } from "@/db/schema";

const db = getDb();
const why = (pattern: RegExp) => (e: unknown) =>
  pattern.test(String((e as { cause?: unknown }).cause ?? e));

type Kind = "claim" | "counter";
async function draft(kind: Kind, unit: string | null) {
  const id = randomUUID();
  await db.insert(activity).values({
    id, seasonId: "s", slug: id, name: `Test ${id}`, section: "special", kind, unit, updatedBy: "test",
  });
  return id;
}
const price = (activityId: string, target: number | null) =>
  db.insert(activityRule).values({
    id: randomUUID(), activityId, version: 1, points: 10, capPeriod: "season", target,
    effectiveFrom: "2027-02-01", createdBy: "test",
  });
const publish = (id: string) =>
  db.update(activity).set({ status: "published" }).where(eq(activity.id, id));

beforeAll(async () => {
  await db.insert(season).values({ id: "s", name: "S", startsOn: "2027-01-01", endsOn: "2027-03-31", tiers: [] });
});

it("ties the unit to counters", async () => {
  await expect(draft("counter", null)).rejects.toSatisfy(why(/activity_unit_ck/));
  await expect(draft("claim", "miles")).rejects.toSatisfy(why(/activity_unit_ck/));
});
it("cannot publish a counter without a target", async () => {
  const id = await draft("counter", "miles");
  await expect(price(id, null)).rejects.toSatisfy(why(/needs a target/));
  await expect(price(id, 0)).rejects.toSatisfy(why(/rule_target_ck/));
  await expect(publish(id)).rejects.toSatisfy(why(/set points before/));
  await price(id, 100);
  await publish(id);
});
it("refuses a target on a claim, and a type change after pricing", async () => {
  const id = await draft("claim", null);
  await expect(price(id, 100)).rejects.toSatisfy(why(/only a counter/));
  await price(id, null);
  await expect(
    db.update(activity).set({ kind: "counter", unit: "miles" }).where(eq(activity.id, id)),
  ).rejects.toSatisfy(why(/type cannot change/));
});
it("keeps one pin for each pair, and none on yourself", async () => {
  const [a, b] = [randomUUID(), randomUUID()];
  await db.insert(pax).values([{ id: a, name: a }, { id: b, name: b }]);
  await db.insert(paxPin).values({ paxId: a, pinnedPaxId: b });
  await expect(db.insert(paxPin).values({ paxId: a, pinnedPaxId: b })).rejects.toSatisfy(why(/pax_pin_pax_id_pinned_pax_id_pk/));
  await expect(db.insert(paxPin).values({ paxId: a, pinnedPaxId: a })).rejects.toSatisfy(why(/pax_pin_self_ck/));
});

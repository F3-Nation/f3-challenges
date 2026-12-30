import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { previewReset, resetPax } from "@/db/reset-pax";
import { databaseUrl } from "@/db/url";

// It clears whole tables, so it gets a database of its own.
const name = `reset_${randomUUID().slice(0, 8)}`;
const url = new URL(databaseUrl());
url.pathname = `/${name}`;
const pool = new Pool({ connectionString: url.href });
const db = drizzle({ client: pool, schema, casing: "snake_case" });
const server = async (statement: string) => {
  const c = new Client({ connectionString: databaseUrl() });
  await c.connect();
  await c.query(statement);
  await c.end();
};
const n = async (table: string) => (await db.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(table)}`)).rows[0].n;

beforeAll(async () => {
  await server(`create database ${name}`);
  await migrate(db, { migrationsFolder: "db/migrations" });
  const tiers = [{ name: "Bronze", points: 1 }];
  await db.insert(schema.season).values([
    { id: "pilot", name: "Fake pilot", startsOn: "2026-12-21", endsOn: "2026-12-30", tiers, isPublic: false },
  ]);
  await db.insert(schema.ao).values({ id: "north", name: "Fake AO North" });
  await db.insert(schema.activity).values({ id: "pilot-post", seasonId: "pilot", slug: "post", name: "Fake post", hint: "", section: "core", kind: "claim", updatedBy: "seed" });
  await db.insert(schema.activityRule).values({ id: "pilot-post-v1", activityId: "pilot-post", version: 1, points: 1, capCount: 1, capPeriod: "day", perAo: true, seasonCap: null, target: null, effectiveFrom: "2026-12-21", createdBy: "seed" });
  await db.insert(schema.gauntletMonth).values({ seasonId: "pilot", month: "2026-12", aoIds: ["north"] });
  await db.insert(schema.user).values({ id: "org", name: "Fake Organizer", email: "organizer@example.com" });
});
afterAll(async () => {
  await pool.end();
  await server(`drop database if exists ${name} with (force)`);
});

const adjust = (paxId: string, seasonId: string) => ({
  id: randomUUID(), seasonId, paxId, kind: "adjust" as const, source: "organizer" as const, activityDate: "2026-12-22",
  points: 1, note: "seed", actor: "org:test", requestId: randomUUID(),
});
beforeEach(async () => {
  await db.execute(sql`alter table ledger_entry disable trigger ledger_entry_no_change`);
  for (const t of ["ledger_entry", "event_attendance", "attendance_hold", "weigh_in", "pax_pin", "pax_token", "pax", "heartbeat"]) await db.execute(sql`delete from ${sql.identifier(t)}`);
  await db.execute(sql`alter table ledger_entry enable trigger ledger_entry_no_change`);
  await db.insert(schema.pax).values([{ id: "a", name: "Fake Alpha" }, { id: "b", name: "Fake Bravo" }]);
  await db.insert(schema.paxPin).values({ paxId: "a", pinnedPaxId: "b" });
  await db.insert(schema.weighIn).values({ id: "w", activityId: "pilot-post", paxId: "a", isStart: true, day: "2026-12-22", pounds: 200 });
  await db.insert(schema.paxToken).values({ id: "t", paxId: "a", kind: "session", tokenHash: "h", createdBy: "pax:a" });
  await db.insert(schema.eventAttendance).values({ eventInstanceId: 1, paxId: "a", aoId: "north", eventDate: "2026-12-22", role: "pax" });
  await db.insert(schema.ledgerEntry).values(adjust("a", "pilot"));
  await db.insert(schema.attendanceHold).values({ fingerprint: "f", rows: 1, workouts: [] });
  await db.insert(schema.heartbeat).values({ job: "backup" });
});

/** Why it refused, once nothing is seen to have changed. */
const refusal = async () => {
  const why = await previewReset(db).then(() => "it did not refuse", (e: Error) => e.message);
  return (await n("pax")) === 2 && (await n("pax_token")) === 1 ? why : "it changed something";
};

describe("resetPax", () => {
  it("clears every PAX and what hangs on them, keeps the rest, and leaves the ledger guarded", async () => {
    const preview = await previewReset(db);
    expect(preview.clear).toMatchObject({ pax: 2, pax_token: 1, pax_pin: 1, weigh_in: 1, ledger_entry: 1, event_attendance: 1, attendance_hold: 1 });
    await resetPax(db, preview);
    for (const t of ["pax", "pax_token", "pax_pin", "weigh_in", "ledger_entry", "event_attendance", "attendance_hold"]) expect(await n(t)).toBe(0);
    for (const t of ["ao", "season", "user", "activity", "activity_rule", "gauntlet_month"]) expect([t, await n(t)]).toEqual([t, 1]);

    await db.insert(schema.pax).values({ id: "c", name: "Fake Charlie" });
    await db.insert(schema.ledgerEntry).values(adjust("c", "pilot"));
    await expect(db.execute(sql`delete from ledger_entry`)).rejects.toThrow();
  });

  it("changes nothing when a row arrived after the counts were shown", async () => {
    const preview = await previewReset(db);
    await db.insert(schema.pax).values({ id: "late", name: "Fake Late" });
    await expect(resetPax(db, preview)).rejects.toThrow("Something changed");
    expect([await n("pax"), await n("ledger_entry")]).toEqual([3, 1]);
  });

  it("refuses once a public season is loaded, even before its first day", async () => {
    await db.insert(schema.season).values({ id: "2090", name: "Fake 2090", startsOn: "2090-01-01", endsOn: "2090-03-31", tiers: [] });
    try {
      expect(await refusal()).toContain("A public season is loaded");
    } finally {
      await db.delete(schema.season).where(sql`id = '2090'`);
    }
  });

  it("puts everything back, the guard too, when a delete fails partway", async () => {
    const preview = await previewReset(db);
    // The last delete fails, after every other table was emptied.
    await db.execute(sql`create function fake_refusal() returns trigger language plpgsql as $$ begin raise exception 'fake'; end $$`);
    await db.execute(sql`create trigger fake_refusal before delete on pax for each row execute function fake_refusal()`);
    try {
      await expect(resetPax(db, preview)).rejects.toThrow();
    } finally {
      await db.execute(sql`drop function fake_refusal() cascade`);
    }
    expect((await previewReset(db)).clear).toEqual(preview.clear);
    await expect(db.execute(sql`delete from ledger_entry`)).rejects.toThrow();
  });

  it("gives up when another transaction holds a table, and changes nothing", async () => {
    const preview = await previewReset(db);
    const other = await pool.connect();
    try {
      await other.query("begin; lock table attendance_hold in row exclusive mode");
      await expect(resetPax(db, preview)).rejects.toMatchObject({ cause: { code: "55P03" } }); // lock_not_available
    } finally {
      await other.query("rollback");
      other.release();
    }
    expect((await previewReset(db)).clear).toEqual(preview.clear);
  }, 30_000);

  it("refuses without a tested backup from the last 2 hours", async () => {
    await db.execute(sql`update heartbeat set at = now() - interval '3 hours'`);
    expect(await refusal()).toContain("last tested backup");
    await db.execute(sql`delete from heartbeat`);
    expect(await refusal()).toContain("last tested backup");
  });
});

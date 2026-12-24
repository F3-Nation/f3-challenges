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
const BEFORE = new Date("2026-12-30T18:00:00Z");
const n = async (table: string) => (await db.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(table)}`)).rows[0].n;

beforeAll(async () => {
  await server(`create database ${name}`);
  await migrate(db, { migrationsFolder: "db/migrations" });
  const tiers = [{ name: "Bronze", points: 1 }];
  await db.insert(schema.season).values([
    { id: "pilot", name: "Fake pilot", startsOn: "2026-12-21", endsOn: "2026-12-30", tiers, isPublic: false },
    { id: "2027", name: "Fake 2027", startsOn: "2027-01-01", endsOn: "2027-03-31", tiers },
  ]);
  await db.insert(schema.ao).values({ id: "north", name: "Fake AO North" });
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
  for (const t of ["ledger_entry", "event_attendance", "pax_pin", "pax_token", "pax", "heartbeat"]) await db.execute(sql`delete from ${sql.identifier(t)}`);
  await db.execute(sql`alter table ledger_entry enable trigger ledger_entry_no_change`);
  await db.insert(schema.pax).values([{ id: "a", name: "Fake Alpha" }, { id: "b", name: "Fake Bravo" }]);
  await db.insert(schema.paxPin).values({ paxId: "a", pinnedPaxId: "b" });
  await db.insert(schema.paxToken).values({ id: "t", paxId: "a", kind: "session", tokenHash: "h", createdBy: "pax:a" });
  await db.insert(schema.eventAttendance).values({ eventInstanceId: 1, paxId: "a", aoId: "north", eventDate: "2026-12-22", role: "pax" });
  await db.insert(schema.ledgerEntry).values(adjust("a", "pilot"));
  await db.insert(schema.heartbeat).values({ job: "backup" });
});

/** Why it refused, once nothing is seen to have changed. */
const refusal = async (now = BEFORE) => {
  const why = await previewReset(db, now).then(() => "it did not refuse", (e: Error) => e.message);
  return (await n("pax")) === 2 && (await n("pax_token")) === 1 ? why : "it changed something";
};

describe("resetPax", () => {
  it("clears every PAX and what hangs on them, keeps the rest, and leaves the ledger guarded", async () => {
    const preview = await previewReset(db, BEFORE);
    expect(preview.clear).toMatchObject({ pax: 2, pax_token: 1, pax_pin: 1, ledger_entry: 1, event_attendance: 1 });
    await resetPax(db, preview, BEFORE);
    for (const t of ["pax", "pax_token", "pax_pin", "ledger_entry", "event_attendance"]) expect(await n(t)).toBe(0);
    expect([await n("ao"), await n("season"), await n("user")]).toEqual([1, 2, 1]);

    await db.insert(schema.pax).values({ id: "c", name: "Fake Charlie" });
    await db.insert(schema.ledgerEntry).values(adjust("c", "pilot"));
    await expect(db.execute(sql`delete from ledger_entry`)).rejects.toThrow();
  });

  it("changes nothing when a row arrived after the counts were shown", async () => {
    const preview = await previewReset(db, BEFORE);
    await db.insert(schema.pax).values({ id: "late", name: "Fake Late" });
    await expect(resetPax(db, preview, BEFORE)).rejects.toThrow("Something changed");
    expect([await n("pax"), await n("ledger_entry")]).toEqual([3, 1]);
  });

  it("refuses from the season's first day in Central time", async () => {
    await expect(previewReset(db, new Date("2027-01-01T05:59:00Z"))).resolves.toBeDefined();
    expect(await refusal(new Date("2027-01-01T06:00:00Z"))).toContain("A public season has started.");
  });

  it("refuses when a public season has entries", async () => {
    await db.insert(schema.ledgerEntry).values({ ...adjust("a", "2027"), activityDate: "2027-01-02" });
    expect(await refusal()).toContain("already has entries");
  });

  it("refuses without a tested backup from the last 2 hours", async () => {
    await db.execute(sql`update heartbeat set at = now() - interval '3 hours'`);
    expect(await refusal()).toContain("last tested backup");
    await db.execute(sql`delete from heartbeat`);
    expect(await refusal()).toContain("last tested backup");
  });
});

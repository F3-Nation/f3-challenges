import { spawnSync } from "node:child_process";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

// Starts a second real test run while this one is going, as another checkout would.
vi.setConfig({ testTimeout: 60_000 });
const LEFTOVER = "f3_challenges_run_00000000_test";
const db = new Client({ connectionString: process.env.DATABASE_URL });

beforeAll(() => db.connect());
afterAll(() => db.end());

function secondRun(url?: string) {
  const env = { ...process.env, TEST_DATABASE_URL: url };
  if (!url) delete env.TEST_DATABASE_URL;
  const { status, stdout, stderr } = spawnSync("npx", ["vitest", "run", "tests/dates.test.ts"], { env, encoding: "utf8" });
  return { status, out: stdout + stderr };
}

it("leaves this run's database alone, and drops one that a killed run left", async () => {
  await db.query(`drop database if exists ${LEFTOVER}`);
  await db.query(`create database ${LEFTOVER}`);

  const second = secondRun();
  expect(second).toMatchObject({ status: 0 });

  // On a dropped database this connection is dead, and the query fails.
  expect((await db.query("select 1 as up")).rows).toEqual([{ up: 1 }]);
  expect((await db.query("select 1 from pg_database where datname = $1", [LEFTOVER])).rows).toEqual([]);
});

it("stops a second run on the same database, and says why", async () => {
  const second = secondRun(process.env.DATABASE_URL);
  expect(second.status).not.toBe(0);
  expect(second.out).toContain("Another test run is using");
  expect((await db.query("select 1 as up")).rows).toEqual([{ up: 1 }]);
});

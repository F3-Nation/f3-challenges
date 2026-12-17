import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { loadScorecard, PLAN_2027, pilotPlan } from "@/db/scorecard-load";
import { ao, ledgerEntry, pax, season } from "@/db/schema";

const run = promisify(execFile);

/** Runs a script the way npm does, against the test database. */
async function script(name: string, ...args: string[]) {
  try {
    const { stdout } = await run("node_modules/.bin/tsx", [`scripts/${name}.ts`, ...args], { env: process.env });
    return { code: 0, out: stdout.trim() };
  } catch (e) {
    const err = e as { code: number; stdout: string; stderr: string };
    return { code: err.code, out: `${err.stdout}${err.stderr}`.trim() };
  }
}

describe("seed:fake on a database with a real season", () => {
  const db = getDb();
  const counts = async () => ({
    seasons: await db.select().from(season),
    pax: await db.$count(pax),
    aos: await db.$count(ao),
    ledger: await db.$count(ledgerEntry),
  });

  beforeAll(async () => {
    // Far from every other test file's seasons. One real, one fake that a run
    // with --starts 2043-03-01 would trim if it got that far.
    await loadScorecard(db, { ...PLAN_2027, id: "t43", startsOn: "2043-06-01", endsOn: "2043-06-30", effectiveFrom: "2043-06-01" });
    await loadScorecard(db, { ...pilotPlan("2043-01-01", "2043-04-30"), id: "fake-2043-01-01" });
  });

  it("refuses with one line that names the fake database, and writes nothing", async () => {
    const before = await counts();
    const result = await script("seed-fake", "--starts", "2043-03-01");
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/^This database holds season \S+, so seed:fake wrote nothing\. .*f3_challenges_fake.*npm run db:fake:setup/);
    expect(result.out.split("\n")).toHaveLength(1);
    expect(await counts()).toEqual(before);
    const [old] = await db.select().from(season).where(eq(season.id, "fake-2043-01-01"));
    expect(old.endsOn).toBe("2043-04-30");
    expect(await db.select().from(season).where(eq(season.id, "fake-2043-03-01"))).toHaveLength(0);
  });
});

describe("script flags", () => {
  it.each([
    ["seed-scorecard", ["--sesaon", "pilot"], /--sesaon.*Usage: npm run seed:scorecard/],
    ["seed-scorecard", ["--season", "pilot", "--from", "12/27/2026", "--to", "2026-12-30"], /^--from must be a date like 2026-12-27$/],
    ["seed-scorecard", ["--season=pilot", "--from=2026-12-27", "--to=2026-02-30"], /^--to must be a date like 2026-12-27$/],
    ["seed-scorecard", ["--season", "2028"], /^--season must be 2027 or pilot$/],
    ["seed-fake", ["--start", "2026-12-28"], /--start\b.*Usage: npm run seed:fake/],
    ["seed-fake", ["--starts"], /--starts.*Usage: npm run seed:fake/],
    ["import-aos", ["--dry-run"], /--dry-run.*Usage: npm run import:aos/],
    ["import-aos", ["extra"], /extra.*Usage: npm run import:aos/],
  ])("%s %j stops with one line", async (name, args, message) => {
    const result = await script(name, ...args);
    expect(result.code).toBe(1);
    expect(result.out).toMatch(message);
    expect(result.out.split("\n")).toHaveLength(1);
  });
});

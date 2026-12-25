import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db/client";
import { loadScorecard } from "@/db/scorecard-load";
import { pilotPlan, readSeasonFile, seasonPlan } from "@/db/season-file";
import { ao, ledgerEntry, pax, season } from "@/db/schema";

const run = promisify(execFile);
const FIXTURE = "tests/fixtures/season.json";
const FILE = readSeasonFile(FIXTURE);

/** Runs a script the way npm does, against the test database. */
async function script(name: string, ...args: string[]) {
  return scriptOn(process.env, name, ...args);
}
async function scriptOn(env: NodeJS.ProcessEnv, name: string, ...args: string[]) {
  try {
    const { stdout } = await run("node_modules/.bin/tsx", [`scripts/${name}.ts`, ...args], { env });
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
    await loadScorecard(db, { ...seasonPlan(FILE), id: "t43", startsOn: "2043-06-01", endsOn: "2043-06-30", effectiveFrom: "2043-06-01" }, FILE);
    await loadScorecard(db, { ...pilotPlan(FILE, "2043-01-01", "2043-04-30"), id: "fake-2043-01-01" }, FILE);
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
    ["seed-scorecard", ["--season", "2028"], /^--season can only be pilot\./],
    ["seed-scorecard", ["--from", "2026-12-27"], /^--from and --to are for the pilot season only$/],
    ["seed-scorecard", ["--season", "pilot"], /^The pilot needs --from and --to/],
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

describe("seed:scorecard checks which database it is before it does anything", () => {
  // An address no test can reach. The script must stop before it connects.
  const AWAY = { ...process.env, DATABASE_URL: "postgresql://nobody:nothing@db.example.invalid:5432/season" };
  const EMPTY = { ...process.env, DATABASE_URL: "" };
  const PILOT = ["--season", "pilot", "--from", "2026-12-27", "--to", "2026-12-30"];

  it.each([
    ["--file", ["--file", FIXTURE]],
    ["--file, even when the file is not there", ["--file", "no-such-file.json"]],
    ["--season pilot", PILOT],
  ])("refuses an empty DATABASE_URL with %s", async (_, args) => {
    expect(await scriptOn(EMPTY, "seed-scorecard", ...args)).toEqual({
      code: 1,
      out: "DATABASE_URL is empty. Sign in to AWS again and load it. Nothing was changed.",
    });
  });

  it("refuses the example on another host, named or not", async () => {
    const plain = await scriptOn(AWAY, "seed-scorecard");
    expect(plain.code).toBe(1);
    expect(plain.out).toMatch(/^This database is not on this machine, so it needs --file/);
    const named = await scriptOn(AWAY, "seed-scorecard", "--file", "region/season.json");
    expect(named.code).toBe(1);
    expect(named.out).toMatch(/^Database: db\.example\.invalid\/season\nregion\/season\.json is the example season/);
  });

  it("names the database, says what will load, and then needs a person", async () => {
    const { code, out } = await scriptOn(AWAY, "seed-scorecard", "--file", FIXTURE);
    expect(code).toBe(1);
    expect(out.split("\n")).toEqual([
      "Database: db.example.invalid/season",
      `Season test-2027: Test Season 2027, 2027-01-01 to 2027-03-31, ${FILE.lines.length} lines.`,
      "Awards paid automatically: Gauntlet, Modified Gauntlet, 6 Pack. Given by hand: Organizer's patch.",
      "A person must run this",
    ]);
  });
});

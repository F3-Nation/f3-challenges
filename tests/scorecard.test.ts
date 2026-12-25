import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { lineHint, rulesOn, scorecardDay } from "@/app/lib/log-lines";
import { getDb } from "@/db/client";
import { loadScorecard, SEASON_ROW, type LoadPlan } from "@/db/scorecard-load";
import { pilotPlan, readSeasonFile, seasonPlan } from "@/db/season-file";
import { activity, activityRule, season } from "@/db/schema";

const FILE = readSeasonFile("tests/fixtures/season.json");
const { season: SEASON, lines: LINES } = FILE;

describe("the scorecard page's rules", () => {
  // The lines as the loader stores them: every rule is version 1 from 1.1.
  const rules = LINES.flatMap((l) =>
    l.rule ? [{ activityId: l.slug, effectiveFrom: FILE.rulesFrom, version: 1 }] : [],
  );
  const published = LINES.filter((l) => l.status === "published").map((l) => l.slug);
  const shown = (today: string) =>
    published.filter((slug) => rulesOn(rules, scorecardDay(SEASON, today)).has(slug));

  it("lists every published line on 12.30, before the season opens", () => {
    expect(scorecardDay(SEASON, "2026-12-30")).toBe("2027-01-01");
    expect(shown("2026-12-30")).toEqual(published);
  });

  it("lists every published line once the season is open", () => {
    expect(shown("2027-01-02")).toEqual(published);
  });

  it("picks the newest version in force on the day", () => {
    const changed = [
      { activityId: "post", effectiveFrom: "2027-01-01", version: 1 },
      { activityId: "post", effectiveFrom: "2027-02-01", version: 2 },
    ];
    expect(rulesOn(changed, "2027-01-31").get("post")?.version).toBe(1);
    expect(rulesOn(changed, "2027-02-01").get("post")?.version).toBe(2);
  });

  it("says who awards a line when its hint does not", () => {
    expect(lineHint({ kind: "award", hint: "Organizers can still award it by hand." })).toBe("Organizers can still award it by hand.");
    expect(lineHint({ kind: "award", hint: "" })).toBe("Organizers award this one.");
    expect(lineHint({ kind: "claim", hint: "Bring a friend." })).toBe("Bring a friend.");
  });
});

describe("loading the scorecard into the real schema", () => {
  const db = getDb();
  // Far from 2027, because the other test files keep seasons in this database
  // and two seasons may not share a loggable day.
  const plan: LoadPlan = {
    ...seasonPlan(FILE),
    id: "t40",
    startsOn: "2040-01-01",
    endsOn: "2040-03-31",
    effectiveFrom: "2040-01-01",
  };
  let first: Awaited<ReturnType<typeof loadScorecard>>;

  beforeAll(async () => {
    first = await loadScorecard(db, plan, FILE);
  });

  it("adds every line and publishes the ones marked published", async () => {
    expect(first.added).toHaveLength(LINES.length);
    const rows = await db.select().from(activity).where(eq(activity.seasonId, "t40"));
    const status = Object.fromEntries(rows.map((r) => [r.slug, r.status]));
    for (const l of LINES) expect(status[l.slug]).toBe(l.status);
  });

  it("stores each rule as version 1 from the plan's first day, with a target only on the counter", async () => {
    const rules = await db.select().from(activityRule);
    const mine = rules.filter((r) => r.activityId.startsWith("t40-"));
    expect(mine).toHaveLength(LINES.filter((l) => l.rule).length);
    for (const r of mine) expect(r).toMatchObject({ version: 1, effectiveFrom: "2040-01-01" });
    expect(mine.filter((r) => r.target !== null)).toMatchObject([{ activityId: "t40-steps", target: 300000, points: 10 }]);
    const [steps] = await db.select().from(activity).where(eq(activity.id, "t40-steps"));
    expect(steps).toMatchObject({ kind: "counter", unit: "steps", startsOn: "2027-01-01", endsOn: "2027-01-31" });
    const post = mine.find((r) => r.activityId === "t40-post");
    expect(post).toMatchObject({ points: 1, capCount: 1, capPeriod: "day", perAo: true });
  });

  it("takes the zone, tiers, dates and rule start from the file", async () => {
    expect(seasonPlan(FILE)).toMatchObject({ id: "test-2027", startsOn: "2027-01-01", effectiveFrom: FILE.rulesFrom, ownDates: true });
    const example = readSeasonFile("region/season.json");
    await loadScorecard(db, { ...seasonPlan(example), startsOn: "2061-01-01", endsOn: "2061-01-31" }, example);
    const [row] = await db.select().from(season).where(eq(season.id, example.season.id));
    expect(row).toMatchObject({ timezone: "America/New_York", tiers: example.season.tiers });
  });

  it("stores each award's definition, and none for an award given by hand or a line that is not one", async () => {
    const rows = await db.select().from(activity).where(eq(activity.seasonId, "t40"));
    const award = Object.fromEntries(rows.map((r) => [r.slug, r.award]));
    for (const l of LINES) expect(award[l.slug]).toEqual(l.award ?? null);
    expect(award["six-pack"]).toMatchObject({ kind: "days", need: 6 });
    expect(award.patch).toBeNull();
  });

  it("changes nothing the second time, and finds no difference", async () => {
    const again = await loadScorecard(db, plan, FILE);
    expect(again).toMatchObject({ seasonAdded: false, added: [], published: [], differs: [] });
    expect(again.skipped).toHaveLength(LINES.length);
  });

  it("adds a line the file gained, reports what differs, and writes none of it", async () => {
    const own = { ...plan, id: "t62", startsOn: "2062-01-01", endsOn: "2062-03-31", effectiveFrom: "2062-01-01" };
    await loadScorecard(db, own, FILE);
    // An organizer repriced a line, published a draft, and made one of their own.
    await db.insert(activityRule).values({
      id: "t62-q-v2", activityId: "t62-q", version: 2, points: 9, capPeriod: "day", perAo: true, effectiveFrom: "2062-01-01", createdBy: "test",
    });
    await db.update(activity).set({ status: "published" }).where(eq(activity.id, "t62-benchmark"));
    await db.insert(activity).values({ id: "t62-own", seasonId: "t62", slug: "own", name: "Taken name", section: "special", kind: "claim", updatedBy: "test" });
    const rows = async () => ({
      season: await db.select().from(season).where(eq(season.id, "t62")),
      lines: await db.select().from(activity).where(eq(activity.seasonId, "t62")).orderBy(activity.id),
      rules: (await db.select().from(activityRule).orderBy(activityRule.id)).filter((r) => r.activityId.startsWith("t62-")),
    });
    const before = await rows();

    const changed = structuredClone(FILE);
    changed.season.tiers[2].points = 120;
    const line = (slug: string) => changed.lines.find((l) => l.slug === slug)!;
    line("post").hint = "Another hint";
    line("six-pack").award!.need = 5;
    line("feb-special").rule = { ...line("study").rule! };
    // The same award with its keys in another order is no difference.
    line("gauntlet").award = Object.fromEntries(Object.entries(line("gauntlet").award!).reverse()) as typeof changed.lines[number]["award"];
    const extra = { ...line("study"), slug: "extra", name: "Extra" };
    changed.lines.push(extra, { ...extra, slug: "clash", name: "TAKEN NAME" });

    const report = await loadScorecard(db, own, changed);
    expect(report).toMatchObject({ seasonAdded: false, added: ["extra"], published: ["extra"] });
    expect(report.differs.map((d) => [d.slug, d.field])).toEqual([
      [SEASON_ROW, "tiers"],
      ["post", "hint"],
      ["q", "rule.points"],
      ["benchmark", "status"],
      ["six-pack", "award"],
      ["feb-special", "rule"],
      ["clash", "name"],
    ]);
    expect(report.differs[2]).toEqual({ slug: "q", field: "rule.points", file: 2, database: 9 });
    const after = await rows();
    expect(after.season).toEqual(before.season);
    expect(after.lines.filter((r) => r.slug !== "extra")).toEqual(before.lines);
    expect(after.rules.filter((r) => r.activityId !== "t62-extra")).toEqual(before.rules);
  });

  it("loads a pilot season that is hidden, ignores line dates and publishes no draft", async () => {
    const report = await loadScorecard(db, pilotPlan(FILE, "2039-12-27", "2039-12-30"), FILE);
    expect(report.seasonAdded).toBe(true);
    const [s] = await db.select().from(season).where(eq(season.id, "pilot"));
    expect(s).toMatchObject({ name: "Test Season 2027 pilot", isPublic: false, graceDays: 0 });
    const rows = await db.select().from(activity).where(eq(activity.seasonId, "pilot"));
    expect(rows.find((r) => r.slug === "steps")).toMatchObject({ status: "published", startsOn: null, endsOn: null });
    expect(rows.find((r) => r.slug === "benchmark")?.status).toBe("draft");
    const rules = await db.select().from(activityRule);
    expect(rules.find((r) => r.id === "pilot-post-v1")?.effectiveFrom).toBe("2039-12-27");
  });

  it("refuses a season whose loggable days overlap another, and writes nothing", async () => {
    // t40 is loggable 2040-01-01 through 2040-04-06.
    const clash = { ...pilotPlan(FILE, "2040-04-06", "2040-04-08"), id: "clash" };
    await expect(loadScorecard(db, clash, FILE)).rejects.toThrow(/overlap/);
    expect(await db.select().from(season).where(eq(season.id, "clash"))).toHaveLength(0);
  });

  it("counts a season's own grace days in the overlap check", async () => {
    // Ends 2039-11-10 and a PAX can log 60 days more, to 2040-01-09: into t40 and the pilot.
    const longGrace = { ...pilotPlan(FILE, "2039-11-01", "2039-11-10"), id: "long-grace", graceDays: 60 };
    await expect(loadScorecard(db, longGrace, FILE)).rejects.toThrow(/overlap/);
    // The same dates with no grace end 2039-11-10 and overlap nothing.
    const noGrace = { ...longGrace, id: "no-grace", graceDays: 0 };
    expect((await loadScorecard(db, noGrace, FILE)).seasonAdded).toBe(true);
  });

  it("allows a season that starts the day after another's last loggable day", async () => {
    const next = { ...pilotPlan(FILE, "2040-04-07", "2040-04-08"), id: "t40b" };
    expect((await loadScorecard(db, next, FILE)).seasonAdded).toBe(true);
  });
});

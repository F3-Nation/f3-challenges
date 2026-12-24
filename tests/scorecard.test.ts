import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { lineHint, rulesOn, scorecardDay } from "@/app/lib/log-lines";
import { getDb } from "@/db/client";
import { loadScorecard, PLAN_2027, pilotPlan, type LoadPlan } from "@/db/scorecard-load";
import { RULES_EFFECTIVE_FROM, SCORECARD_2027, SEASON_2027 } from "@/db/scorecard-2027";
import { activity, activityRule, season } from "@/db/schema";

// slug: [points, cap count, cap period, per AO]
const EXPECTED: Record<string, [number, number, string, boolean]> = {
  post: [1, 1, "day", true],
  "pre-party": [1, 1, "day", false],
  q: [2, 1, "day", true],
  "second-f": [2, 1, "day", false],
  "one-on-one": [2, 1, "day", false],
  outpost: [3, 1, "day", true],
  serve: [3, 1, "day", false],
  "black-ops-q": [3, 1, "day", false],
  shieldlock: [3, 1, "month", false],
  "eight-mile": [3, 1, "day", false],
  dr: [3, 1, "day", false],
  fng: [3, 3, "day", false],
  "hero-wod": [5, 1, "season", false],
  burpees: [10, 1, "season", false],
  "new-testament": [10, 1, "season", false],
  "freed-to-lead": [10, 1, "season", false],
  "ruck-13": [10, 1, "season", false],
  gauntlet: [10, 1, "season", false],
  "gauntlet-modified": [5, 1, "season", false],
  "q-source": [5, 1, "season", false],
  "six-pack": [5, 1, "week", false],
};

const bySlug = new Map(SCORECARD_2027.map((l) => [l.slug, l]));

describe("scorecard data", () => {
  it.each(Object.entries(EXPECTED))("%s: points and cap", (slug, [points, count, period, perAo]) => {
    const rule = bySlug.get(slug)?.rule;
    expect(rule).toMatchObject({ points, capCount: count, capPeriod: period, perAo });
  });

  it("uses the short names on a fresh load", () => {
    const line = (slug: string) => SCORECARD_2027.find((l) => l.slug === slug);
    expect(line("one-on-one")).toMatchObject({ name: "1-on-1", hint: "With another PAX. Not with a 2.0." });
    expect(line("outpost")).toMatchObject({ name: "Outpost", hint: "Pick it as your AO on Log." });
  });

  it("has exactly the lines in the table, once each", () => {
    expect(SCORECARD_2027.map((l) => l.slug).sort()).toEqual(
      [...Object.keys(EXPECTED), "feb-special", "mar-special"].sort(),
    );
  });

  it("caps six-pack at two a season and nothing else", () => {
    for (const l of SCORECARD_2027)
      expect(l.rule?.seasonCap ?? null).toBe(l.slug === "six-pack" ? 2 : null);
  });

  it("counts per AO for post, q and outpost only", () => {
    const perAo = SCORECARD_2027.filter((l) => l.rule?.perAo).map((l) => l.slug);
    expect(perAo.sort()).toEqual(["outpost", "post", "q"]);
  });

  it("asks for an AO on post, q and outpost only, and Outpost has its own", () => {
    const asked = SCORECARD_2027.filter((l) => l.aoKind).map((l) => [l.slug, l.aoKind]);
    expect(asked).toEqual([["post", "any_post"], ["q", "any_post"], ["outpost", "outpost"]]);
  });

  it("counts toward 6 Pack days for post, outpost and dr", () => {
    expect(SCORECARD_2027.filter((l) => l.isPost).map((l) => l.slug)).toEqual(["post", "outpost", "dr"]);
  });

  it("needs a note for black-ops-q, dr and fng", () => {
    expect(SCORECARD_2027.filter((l) => l.noteRequired).map((l) => l.slug)).toEqual(["black-ops-q", "dr", "fng"]);
  });

  it("has three award lines, worked out from posts: gauntlet, gauntlet-modified and six-pack", () => {
    expect(SCORECARD_2027.filter((l) => l.kind === "award").map((l) => l.slug)).toEqual([
      "gauntlet",
      "gauntlet-modified",
      "six-pack",
    ]);
  });

  it("has one burpee challenge, which adds up to 100 a day over January", () => {
    expect(SCORECARD_2027.filter((l) => /burpee/i.test(l.name)).map((l) => l.slug)).toEqual(["burpees"]);
    expect(bySlug.get("burpees")).toMatchObject({
      kind: "counter",
      unit: "burpees",
      startsOn: "2027-01-01",
      endsOn: "2027-01-31",
      rule: { target: 31 * 100 },
    });
  });

  it("sets a unit and a target on counters only", () => {
    const slugs = (keep: (l: (typeof SCORECARD_2027)[number]) => boolean) => SCORECARD_2027.filter(keep).map((l) => l.slug);
    const counters = slugs((l) => l.kind === "counter");
    expect(slugs((l) => l.unit !== null)).toEqual(counters);
    expect(slugs((l) => (l.rule?.target ?? null) !== null)).toEqual(counters);
  });

  it("leaves the February and March specials as unpriced drafts", () => {
    for (const slug of ["feb-special", "mar-special"])
      expect(bySlug.get(slug)).toMatchObject({ status: "draft", rule: null });
  });

  it("hides hero-wod and ruck-13 until organizers set a date", () => {
    for (const slug of ["hero-wod", "ruck-13"]) expect(bySlug.get(slug)?.status).toBe("draft");
  });

  it("has Bronze 50, Silver 75, Gold 100 over 1.1 to 3.31", () => {
    expect(SEASON_2027).toMatchObject({ id: "2027", startsOn: "2027-01-01", endsOn: "2027-03-31", graceDays: 6 });
    expect(SEASON_2027.tiers).toEqual([
      { name: "Bronze", points: 50 },
      { name: "Silver", points: 75 },
      { name: "Gold", points: 100 },
    ]);
  });
});

describe("the scorecard page's rules", () => {
  // The 2027 lines as the seed stores them: every rule is version 1 from 1.1.
  const rules = SCORECARD_2027.flatMap((l) =>
    l.rule ? [{ activityId: l.slug, effectiveFrom: RULES_EFFECTIVE_FROM, version: 1 }] : [],
  );
  const published = SCORECARD_2027.filter((l) => l.status === "published").map((l) => l.slug);
  const shown = (today: string) =>
    published.filter((slug) => rulesOn(rules, scorecardDay(SEASON_2027, today)).has(slug));

  it("lists every published line on 12.30, before the season opens", () => {
    expect(scorecardDay(SEASON_2027, "2026-12-30")).toBe("2027-01-01");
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

  it("says once who awards a line: worked out from posts, and organizers can still award it", () => {
    for (const l of SCORECARD_2027.filter((x) => x.kind === "award")) {
      expect(lineHint(l).match(/organizers/gi)).toHaveLength(1);
      expect(lineHint(l)).toContain("Worked out from your posts. Organizers can still award it by hand.");
    }
    expect(lineHint({ kind: "award", hint: "" })).toBe("Organizers award this one.");
    expect(lineHint({ kind: "claim", hint: "Bring a friend." })).toBe("Bring a friend.");
  });
});

describe("loading the scorecard into the real schema", () => {
  const db = getDb();
  // Far from 2027, because the other test files keep seasons in this database
  // and two seasons may not share a loggable day.
  const plan: LoadPlan = {
    ...PLAN_2027,
    id: "t40",
    startsOn: "2040-01-01",
    endsOn: "2040-03-31",
    effectiveFrom: "2040-01-01",
  };
  let first: Awaited<ReturnType<typeof loadScorecard>>;

  beforeAll(async () => {
    first = await loadScorecard(db, plan);
  });

  it("adds every line and publishes the ones marked published", async () => {
    expect(first.added).toHaveLength(SCORECARD_2027.length);
    const rows = await db.select().from(activity).where(eq(activity.seasonId, "t40"));
    const status = Object.fromEntries(rows.map((r) => [r.slug, r.status]));
    for (const l of SCORECARD_2027) expect(status[l.slug]).toBe(l.status);
  });

  it("stores each rule as version 1 from the plan's first day, with a target only on the counter", async () => {
    const rules = await db.select().from(activityRule);
    const mine = rules.filter((r) => r.activityId.startsWith("t40-"));
    expect(mine).toHaveLength(SCORECARD_2027.filter((l) => l.rule).length);
    for (const r of mine) expect(r).toMatchObject({ version: 1, effectiveFrom: "2040-01-01" });
    expect(mine.filter((r) => r.target !== null)).toMatchObject([{ activityId: "t40-burpees", target: 3100, points: 10 }]);
    const [burpees] = await db.select().from(activity).where(eq(activity.id, "t40-burpees"));
    expect(burpees).toMatchObject({ kind: "counter", unit: "burpees" });
    const post = mine.find((r) => r.activityId === "t40-post");
    expect(post).toMatchObject({ points: 1, capCount: 1, capPeriod: "day", perAo: true });
  });

  it("uses 2027 dates and rule start by default", () => {
    expect(PLAN_2027).toMatchObject({ id: "2027", startsOn: "2027-01-01", effectiveFrom: RULES_EFFECTIVE_FROM, ownDates: true });
  });

  it("changes nothing the second time", async () => {
    const again = await loadScorecard(db, plan);
    expect(again).toMatchObject({ seasonAdded: false, added: [], published: [] });
    expect(again.skipped).toHaveLength(SCORECARD_2027.length);
  });

  it("loads a pilot season that is hidden, ignores line dates and publishes no draft", async () => {
    const report = await loadScorecard(db, pilotPlan("2039-12-27", "2039-12-30"));
    expect(report.seasonAdded).toBe(true);
    const [s] = await db.select().from(season).where(eq(season.id, "pilot"));
    expect(s).toMatchObject({ isPublic: false, graceDays: 0 });
    const rows = await db.select().from(activity).where(eq(activity.seasonId, "pilot"));
    expect(rows.find((r) => r.slug === "burpees")).toMatchObject({ status: "published", startsOn: null, endsOn: null });
    expect(rows.find((r) => r.slug === "hero-wod")?.status).toBe("draft");
    const rules = await db.select().from(activityRule);
    expect(rules.find((r) => r.id === "pilot-post-v1")?.effectiveFrom).toBe("2039-12-27");
  });

  it("refuses a season whose loggable days overlap another, and writes nothing", async () => {
    // t40 is loggable 2040-01-01 through 2040-04-06.
    const clash = { ...pilotPlan("2040-04-06", "2040-04-08"), id: "clash" };
    await expect(loadScorecard(db, clash)).rejects.toThrow(/overlap/);
    expect(await db.select().from(season).where(eq(season.id, "clash"))).toHaveLength(0);
  });

  it("counts a season's own grace days in the overlap check", async () => {
    // Ends 2039-11-10 and a PAX can log 60 days more, to 2040-01-09: into t40 and the pilot.
    const longGrace = { ...pilotPlan("2039-11-01", "2039-11-10"), id: "long-grace", graceDays: 60 };
    await expect(loadScorecard(db, longGrace)).rejects.toThrow(/overlap/);
    // The same dates with no grace end 2039-11-10 and overlap nothing.
    const noGrace = { ...longGrace, id: "no-grace", graceDays: 0 };
    expect((await loadScorecard(db, noGrace)).seasonAdded).toBe(true);
  });

  it("allows a season that starts the day after another's last loggable day", async () => {
    const next = { ...pilotPlan("2040-04-07", "2040-04-08"), id: "t40b" };
    expect((await loadScorecard(db, next)).seasonAdded).toBe(true);
  });
});

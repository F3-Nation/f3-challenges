import type { Tier } from "./schema";

export type CapPeriod = "day" | "week" | "month" | "season";

export type ScorecardRule = {
  points: number;
  capCount: number;
  capPeriod: CapPeriod;
  perAo: boolean;
  seasonCap: number | null;
  /** Set for a counter: what a PAX adds up to. Null for the rest. */
  target: number | null;
};

export type ScorecardLine = {
  slug: string;
  name: string;
  hint: string;
  section: "core" | "special";
  kind: "claim" | "counter" | "award";
  status: "draft" | "published";
  aoKind: "any_post" | "outpost" | null;
  isPost: boolean;
  noteRequired: boolean;
  /** What a counter counts, such as "miles". Null for the rest. */
  unit: string | null;
  startsOn: string | null;
  endsOn: string | null;
  /** null means unpriced: the line stays a draft until organizers price it. */
  rule: ScorecardRule | null;
};

export const SEASON_2027 = {
  id: "2027",
  name: "Iron Clad 2027",
  startsOn: "2027-01-01",
  endsOn: "2027-03-31",
  timezone: "America/Chicago",
  graceDays: 6,
  isPublic: true,
  tiers: [
    { name: "Bronze", points: 50 },
    { name: "Silver", points: 75 },
    { name: "Gold", points: 100 },
  ] satisfies Tier[],
};

/** Every rule is version 1 and starts on the first day of the season. */
export const RULES_EFFECTIVE_FROM = "2027-01-01";

const once = (
  points: number,
  capPeriod: CapPeriod,
  more: Partial<ScorecardRule> = {},
): ScorecardRule => ({
  points,
  capCount: 1,
  capPeriod,
  perAo: false,
  seasonCap: null,
  target: null,
  ...more,
});

const line = (
  slug: string,
  name: string,
  rule: ScorecardRule | null,
  more: Partial<Omit<ScorecardLine, "slug" | "name" | "rule">> = {},
): ScorecardLine => ({
  slug,
  name,
  hint: "",
  section: "special",
  kind: "claim",
  status: "published",
  aoKind: null,
  isPost: false,
  noteRequired: false,
  unit: null,
  startsOn: null,
  endsOn: null,
  rule,
  ...more,
});

const core = { section: "core" } as const;

/** The award lines' hint: the evaluator pays them, organizers still may. */
export const FROM_POSTS = "Worked out from your posts. Organizers can still award it by hand.";

export const SCORECARD_2027: ScorecardLine[] = [
  line("post", "Post at an AO", once(1, "day", { perAo: true }), {
    ...core,
    hint: "One per AO per day. Black Ops AOs count.",
    aoKind: "any_post",
    isPost: true,
  }),
  line("pre-party", "Pre-party, 30 min", once(1, "day"), core),
  line("q", "Q a beatdown", once(2, "day", { perAo: true }), {
    ...core,
    hint: "Adds to the post point.",
    aoKind: "any_post",
  }),
  line("second-f", "2ndF event", once(2, "day"), core),
  line("one-on-one", "1-on-1", once(2, "day"), {
    ...core,
    hint: "With another PAX. Not with a 2.0.",
  }),
  line("outpost", "Outpost", once(3, "day", { perAo: true }), {
    ...core,
    hint: "Pick it as your AO on Log.",
    aoKind: "outpost",
    isPost: true,
  }),
  line("serve", "Serve in the community", once(3, "day"), {
    ...core,
    hint: "Not regular church activities.",
  }),
  line("black-ops-q", "Organize and Q a Black Ops", once(3, "day"), {
    ...core,
    hint: "A new one, not the standing Thursday or Saturday ones.",
    noteRequired: true,
  }),
  line("shieldlock", "Shieldlock, 30 min", once(3, "month"), core),
  line("eight-mile", "8-mile ruck or run outside an AO", once(3, "day"), core),
  line("dr", "Post DR (downrange)", once(3, "day"), {
    ...core,
    hint: "At least 1 hour away. Add the place.",
    noteRequired: true,
    isPost: true,
  }),
  line("fng", "Bring an FNG (first-timer)", once(3, "day", { capCount: 3 }), {
    ...core,
    hint: "Add the FNG's F3 name. A 2.0 is not an FNG.",
    noteRequired: true,
  }),
  line("hero-wod", "Hero WOD", once(5, "season"), { status: "draft" }),
  line("burpees", "100-Burpee Challenge", once(10, "season", { target: 3100 }), {
    kind: "counter",
    unit: "burpees",
    hint: "100 a day, all January. Burpees done at an AO count.",
    startsOn: "2027-01-01",
    endsOn: "2027-01-31",
  }),
  line("new-testament", "Read the New Testament", once(10, "season")),
  line("freed-to-lead", "Read Freed to Lead", once(10, "season")),
  line("ruck-13", "13.1-mile ruck", once(10, "season"), { status: "draft" }),
  line("gauntlet", "Gauntlet, every AO in 1 month", once(10, "season"), {
    hint: `A post at every Gauntlet AO in one calendar month. ${FROM_POSTS}`,
    kind: "award",
  }),
  line(
    "gauntlet-modified",
    "Modified Gauntlet, every AO in 3 months",
    once(5, "season"),
    {
      hint: `A post at every Gauntlet AO over the season. Not paid on top of the Gauntlet. ${FROM_POSTS}`,
      kind: "award",
    },
  ),
  line("q-source", "Q a Q-Source", once(5, "season")),
  line("six-pack", "6 Pack, all 6 days in a week", once(5, "week", { seasonCap: 2 }), {
    hint: `A post on each of Monday to Saturday. A DR post counts. ${FROM_POSTS}`,
    kind: "award",
  }),
  line("feb-special", "February special", null, { status: "draft" }),
  line("mar-special", "March special", null, { status: "draft" }),
];

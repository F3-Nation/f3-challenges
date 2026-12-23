import { z } from "zod";

// The wording people may change without a deploy (docs/runbook.md, Site copy).
// Each default is what shows when nothing is published. No points, rules or
// tiers: those come from the scorecard tables. Give a new string a default and
// keep version 1; files published before it stay valid. Raise the version only
// when files already published would be wrong for the new code.

/** One line of plain text. React escapes it anyway; this tells the writer early. */
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1, "must not be empty")
    .max(max, `must be at most ${max} characters`)
    .refine((s) => !/\p{Cc}/u.test(s), "must be one line")
    .refine((s) => !/<[a-z/!]/i.test(s), "must be plain text, with no HTML");

const heading = text(60);
const help = text(240);

const SiteCopySchema = z.object({
  version: z.literal(1, "must be 1"),
  /** The opening page, at /. */
  home: z
    .object({
      group: heading.default("F3 Muletown"),
      headline: heading.default("Opens January 1"),
      details: help.default("Runs through March 31, 2027. Logging opens here on day one, with a personal link from an organizer."),
      footnote: help.default("The 2026 challenge has ended. Watch Slack for the 2027 scorecard."),
    })
    .prefault({}),
  log: z
    .object({
      beforeOpening: help.default("Come back then and tap once to log your post."),
      moreWays: heading.default("More ways to earn"),
      moreWaysList: help.default("Serve, FNG, downrange and more"),
      goals: heading.default("Season goals"),
    })
    .prefault({}),
  me: z
    .object({
      awards: heading.default("Awards on the way"),
      restDays: help.default("Rest days show here too. Tap a day you worked out to log it."),
      allPosted: help.default("Every day this past week has a post. Nice work."),
      goal: heading.default("Your goal"),
      openPoints: heading.default("Points still open"),
      reminder: heading.default("Add a daily reminder to your calendar"),
      history: heading.default("Your history"),
      historyEmpty: help.default("Nothing logged yet."),
    })
    .prefault({}),
  scorecard: z
    .object({
      intro: help.default("Points for each line. Your own totals are on your page."),
      core: heading.default("Every day lines"),
      specials: heading.default("Specials"),
      podium: heading.default("Podium levels"),
    })
    .prefault({}),
});

export type SiteCopy = z.infer<typeof SiteCopySchema>;

export const DEFAULT_COPY: SiteCopy = SiteCopySchema.parse({ version: 1 });

/**
 * What the app accepts: a string the file leaves out gets its default, and one
 * this build does not know is ignored, so code and copy can ship in any order.
 * Anything else wrong refuses the whole file.
 */
export function readCopy(json: string): SiteCopy {
  let file: unknown;
  try {
    file = JSON.parse(json);
  } catch {
    throw new Error("not valid JSON");
  }
  const found = SiteCopySchema.safeParse(file);
  if (found.success) return found.data;
  throw new Error(found.error.issues.map((i) => `${i.path.join(".") || "file"}: ${i.message}`).join("; "));
}

/** Every value by its dotted name, like home.headline. */
export function flatCopy(copy: object): Map<string, unknown> {
  const flat = new Map<string, unknown>();
  for (const [name, value] of Object.entries(copy) as [string, unknown][]) {
    if (typeof value === "object" && value !== null)
      for (const [k, v] of flatCopy(value)) flat.set(`${name}.${k}`, v);
    else flat.set(name, value);
  }
  return flat;
}

import { z } from "zod";
import { region } from "./region";

// The wording people may change without a deploy (docs/runbook.md, Site copy).
// Each default is what shows when nothing is published: the region file's `copy`
// for a string it names, else the neutral text here. No points, rules or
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

/** The region's own text for a string, by its dotted name, or `neutral`. */
function own(name: string, neutral: string): string {
  const [section, key] = name.split(".");
  return region.copy?.[section]?.[key] ?? neutral;
}

const heading = text(60);
const help = text(240);

const SiteCopySchema = z.object({
  version: z.literal(1, "must be 1"),
  /** The opening page, at /. */
  home: z
    .object({
      group: heading.default(own("home.group", region.region)),
      headline: heading.default(own("home.headline", "Opening soon")),
      details: help.default(own("home.details", "Logging opens here on day one, with a personal link from an organizer.")),
      footnote: help.default(own("home.footnote", "Ask an organizer for the dates and the scorecard.")),
    })
    .prefault({}),
  log: z
    .object({
      beforeOpening: help.default(own("log.beforeOpening", "Come back then and tap once to log your post.")),
      moreWays: heading.default(own("log.moreWays", "More ways to earn")),
      moreWaysList: help.default(own("log.moreWaysList", "Serve, FNG, downrange and more")),
      goals: heading.default(own("log.goals", "Season goals")),
    })
    .prefault({}),
  me: z
    .object({
      goal: heading.default(own("me.goal", "Your goal")),
      reminder: heading.default(own("me.reminder", "Add a daily reminder to your calendar")),
      history: heading.default(own("me.history", "Your history")),
      historyEmpty: help.default(own("me.historyEmpty", "Nothing logged yet.")),
    })
    .prefault({}),
  scorecard: z
    .object({
      intro: help.default(own("scorecard.intro", "Points for each line. Your own totals are on your page.")),
      core: heading.default(own("scorecard.core", "Every day lines")),
      specials: heading.default(own("scorecard.specials", "Specials")),
      podium: heading.default(own("scorecard.podium", "Podium levels")),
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

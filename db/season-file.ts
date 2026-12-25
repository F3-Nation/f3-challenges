import { readFileSync } from "node:fs";
import { checkSeason, parseFile, SeasonFile } from "../app/lib/region-schema";
import type { LoadPlan } from "./scorecard-load";

/** The made-up season in the repo. For this machine only. */
export const EXAMPLE_FILE = "region/season.json";

/** Reads and checks a season file, with every default filled in. Throws one line per problem. */
export function readSeasonFile(path: string): SeasonFile {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    throw new Error(`Cannot read ${path}: ${(e as Error).message}`, { cause: e });
  }
  const parsed = parseFile<SeasonFile>(SeasonFile, path, text);
  const errors = parsed.ok ? checkSeason(parsed.value, path) : parsed.errors;
  if (!parsed.ok || errors.length) throw new Error(errors.join("\n"));
  return parsed.value;
}

/** The season as the file gives it. */
export const seasonPlan = ({ season, rulesFrom }: SeasonFile): LoadPlan => ({
  id: season.id,
  name: season.name,
  startsOn: season.startsOn,
  endsOn: season.endsOn,
  graceDays: season.graceDays,
  isPublic: season.isPublic,
  ownDates: true,
  effectiveFrom: rulesFrom,
});

/** Hidden from the front page, no grace days, rules from its first day. */
export const pilotPlan = ({ season }: SeasonFile, from: string, to: string): LoadPlan => ({
  id: "pilot",
  name: `${season.name} pilot`,
  startsOn: from,
  endsOn: to,
  graceDays: 0,
  isPublic: false,
  ownDates: false,
  effectiveFrom: from,
});

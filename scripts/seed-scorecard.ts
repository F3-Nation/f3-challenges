import { GAUNTLET, MODIFIED, SIX_PACK } from "../app/lib/awards";
import type { SeasonFile } from "../app/lib/region-schema";
import { getDb } from "../db/client";
import { confirmTarget, isLocal, namedTarget } from "../db/non-prod-guard";
import { loadScorecard, type LoadPlan, type LoadReport } from "../db/scorecard-load";
import { EXAMPLE_FILE, pilotPlan, readSeasonFile, seasonPlan } from "../db/season-file";
import { dateFlag, readFlags } from "./flags";

// Loads a region's season file. Only adds: see db/scorecard-load.ts.
//   npm run seed:scorecard                             the example, on this machine only
//   npm run seed:scorecard -- --file ~/region/season.json
//   npm run seed:scorecard -- --file ~/region/season.json --season pilot --from 2026-12-27 --to 2026-12-30
const USAGE = "npm run seed:scorecard [-- --file season.json] [--season pilot --from 2026-12-27 --to 2026-12-30]";

function args() {
  const f = readFlags(["file", "season", "from", "to"], USAGE);
  if (f.season !== undefined && f.season !== "pilot") throw new Error("--season can only be pilot. The season itself comes from --file");
  const from = dateFlag("from", f.from);
  const to = dateFlag("to", f.to);
  if (f.season === undefined) {
    if (from || to) throw new Error("--from and --to are for the pilot season only");
    return { file: f.file, pilot: null };
  }
  if (!from || !to || from > to) throw new Error("The pilot needs --from and --to, with from before to");
  return { file: f.file, pilot: { from, to } };
}

async function main() {
  const { file: path, pilot } = args();
  // First, before the file is even read: with an expired AWS sign-in the
  // address is empty, and the local database would look like success.
  if (path || pilot) namedTarget();
  if (!path && !isLocal()) throw new Error(`This database is not on this machine, so it needs --file. Usage: ${USAGE}`);
  const file = readSeasonFile(path ?? EXAMPLE_FILE);
  if (file.example && !isLocal())
    throw new Error(`${path} is the example season, and this database is not on this machine. Use the region's own file. Nothing was changed.`);
  const plan = pilot ? pilotPlan(file, pilot.from, pilot.to) : seasonPlan(file);
  console.log(summary(plan, file));
  await confirmTarget();
  console.log(result(await loadScorecard(getDb(), plan, file)));
}

const list = (lines: SeasonFile["lines"]) => lines.map((l) => l.award?.label ?? l.name).join(", ") || "none";

function summary(plan: LoadPlan, file: SeasonFile): string {
  // The evaluator knows these three by slug, whatever the file's award object says.
  const paid = new Set([SIX_PACK, GAUNTLET, MODIFIED]);
  const awards = file.lines.filter((l) => l.kind === "award");
  const automatic = awards.filter((l) => paid.has(l.slug));
  const byHand = awards.filter((l) => !paid.has(l.slug));
  const unused = byHand.filter((l) => l.award);
  return [
    `Season ${plan.id}: ${plan.name}, ${plan.startsOn} to ${plan.endsOn}, ${file.lines.length} lines.`,
    `Awards paid automatically: ${list(automatic)}. Given by hand: ${list(byHand)}.`,
    ...(unused.length ? [`Only ${[...paid].join(", ")} are paid automatically today, so the award rules of ${list(unused)} are stored but not used.`] : []),
  ].join("\n");
}

function result(r: LoadReport): string {
  const show = (v: unknown) => (v === null ? "nothing" : JSON.stringify(v));
  return [
    `Season ${r.seasonId}: ${r.seasonAdded ? "created" : "already there"}. ` +
      `Added ${r.added.length} lines (${r.published.length} published), ` +
      `skipped ${r.skipped.length} that already existed. ${r.differs.length} differences.`,
    ...r.differs.map((d) => `  ${d.slug} ${d.field}: the file says ${show(d.file)}, the database has ${show(d.database)}`),
    ...(r.differs.length ? ["Nothing was changed for these. An organizer can edit a line on the Specials page."] : []),
  ].join("\n");
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);

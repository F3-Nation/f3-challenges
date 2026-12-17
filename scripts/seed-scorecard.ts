import { getDb } from "../db/client";
import { confirmTarget } from "../db/non-prod-guard";
import { loadScorecard, pilotPlan } from "../db/scorecard-load";
import { dateFlag, readFlags } from "./flags";

// Usage:
//   npm run seed:scorecard
//   npm run seed:scorecard -- --season pilot --from 2026-12-27 --to 2026-12-30
const USAGE = "npm run seed:scorecard [-- --season pilot --from 2026-12-27 --to 2026-12-30]";

function args() {
  const f = readFlags(["season", "from", "to"], USAGE);
  const season = f.season ?? "2027";
  if (season !== "2027" && season !== "pilot") throw new Error("--season must be 2027 or pilot");
  return { season, from: dateFlag("from", f.from), to: dateFlag("to", f.to) };
}

async function main() {
  const { season, from, to } = args();
  await confirmTarget();
  const db = getDb();
  if (season === "2027") {
    if (from || to)
      throw new Error("--from and --to are for the pilot season only");
    report(await loadScorecard(db));
    return;
  }
  if (!from || !to || from > to)
    throw new Error("The pilot needs --from and --to, with from before to");
  report(await loadScorecard(db, pilotPlan(from, to)));
}

function report(r: Awaited<ReturnType<typeof loadScorecard>>) {
  console.log(
    `Season ${r.seasonId}: ${r.seasonAdded ? "created" : "already there"}. ` +
      `Added ${r.added.length} lines (${r.published.length} published), ` +
      `skipped ${r.skipped.length} that already existed.`,
  );
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);

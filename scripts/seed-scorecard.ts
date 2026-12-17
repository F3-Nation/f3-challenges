import { z } from "zod";
import { getDb } from "../db/client";
import { confirmTarget } from "../db/non-prod-guard";
import { loadScorecard, pilotPlan } from "../db/scorecard-load";

// Usage:
//   npm run seed:scorecard
//   npm run seed:scorecard -- --season pilot --from 2026-12-27 --to 2026-12-30
const Args = z.object({
  season: z.string().regex(/^[\w-]{1,32}$/, "Bad season id").default("2027"),
  from: z.iso.date("--from must be YYYY-MM-DD").optional(),
  to: z.iso.date("--to must be YYYY-MM-DD").optional(),
});

function flags(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key.startsWith("--") || value === undefined)
      throw new Error(`Expected --name value pairs, got "${key}"`);
    out[key.slice(2)] = value;
  }
  return out;
}

async function main() {
  const args = Args.parse(flags(process.argv.slice(2)));
  await confirmTarget();
  const db = getDb();
  if (args.season === "2027") {
    if (args.from || args.to)
      throw new Error("--from and --to are for the pilot season only");
    report(await loadScorecard(db));
    return;
  }
  if (args.season !== "pilot")
    throw new Error('The only other season is "pilot"');
  if (!args.from || !args.to || args.from > args.to)
    throw new Error("The pilot needs --from and --to, with from before to");
  report(await loadScorecard(db, pilotPlan(args.from, args.to)));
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

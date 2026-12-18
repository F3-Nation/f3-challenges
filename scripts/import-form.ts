import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importForm } from "../app/lib/form-import";
import { getDb } from "../db/client";
import { confirmTarget } from "../db/non-prod-guard";

// Credits the rows of a form export, as source "form". The CSV holds PAX
// names, so it must live outside this public repo. Running it twice adds
// nothing. Rows it cannot match are printed here, for an organizer to read.
//   npm run import:form -- ~/Downloads/form-rows.csv
const USAGE = "npm run import:form -- /path/to/form-rows.csv";
const REPO = fileURLToPath(new URL("..", import.meta.url));

/** The real location of the file, or an error if it is missing or inside the repo. */
function outsideRepo(args: string[]): string {
  if (args.length !== 1) throw new Error(`Give exactly one CSV path. Usage: ${USAGE}`);
  const file = path.resolve(args[0]);
  if (!existsSync(file)) throw new Error(`There is no file at ${file}.`);
  const real = realpathSync(file);
  const root = realpathSync(REPO);
  if (real === root || real.startsWith(root + path.sep))
    throw new Error("That file is inside this repo. Move it somewhere outside first, so it cannot be committed.");
  return real;
}

async function main() {
  const file = outsideRepo(process.argv.slice(2));
  await confirmTarget();

  const result = await importForm(getDb(), readFileSync(file, "utf8"));
  console.log(`Credited ${result.credited}. Already there ${result.repeated}. Not imported ${result.unmatched.length}.`);
  for (const u of result.unmatched) console.log(`  line ${u.line}${u.name ? ` (${u.name})` : ""}: ${u.reason}`);
  process.exit(0);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

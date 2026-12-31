import { createInterface } from "node:readline/promises";
import { parseRenames, renamePax } from "../app/lib/roster";
import { getDb } from "../db/client";
import { approvedTarget, confirmTarget } from "../db/non-prod-guard";
import { approvedScript, approvedValue } from "../db/phone-approval";
import { readFlags } from "./flags";

// Renames PAX, for example from a legal name to an F3 name. The names are typed
// or read from the approved text, so they are never in a flag or shell history.
// Against production, a person runs this at a terminal, or an approver in
// CHANGE.md approves it on their phone (docs/runbook.md, Rename a PAX).
const USAGE = "npx tsx scripts/rename-pax.ts";

async function main() {
  readFlags([], USAGE);
  const script = approvedScript();
  let line: string;
  if (script === undefined) {
    await confirmTarget();
    const io = createInterface({ input: process.stdin, output: process.stdout });
    line = await io.question("Old Name -> New Name, with ; between several: ");
    io.close();
  } else {
    approvedTarget(approvedValue(script, "database"));
    line = approvedValue(script, "rename");
  }
  const renames = parseRenames(line);
  await renamePax(getDb(), renames);
  console.log(`Renamed ${renames.length} PAX. Their links still work.`);
  process.exit(0);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addDays, localToday } from "../app/lib/dates";
import { attendanceSource, missingKeyText } from "../app/lib/f3-bigquery";
import { apiBase } from "../app/lib/f3-nation";
import { linkMessage } from "../app/lib/link-message";
import { region } from "../app/lib/region";
import { addFromF3, ROSTER_MAX } from "../app/lib/roster";
import { readRoster, regionPax, rosterCsv } from "../app/lib/roster-f3";
import { getDb } from "../db/client";
import { confirmTarget, isLocal, namedTarget } from "../db/non-prod-guard";
import { ownRegion } from "./region/own";

// Builds the season's roster from F3 Nation's attendance (docs/runbook.md,
// Building the roster). Both files hold PAX names and the second holds sign-in
// links, so they must live outside this public repo, and no name is printed.
const USAGE = `npx tsx scripts/roster.ts list <new roster.csv>
npx tsx scripts/roster.ts add <reviewed roster.csv> <new messages.txt> <site address>`;
const DAYS = 90;
const MIN_POSTS = 2;
const REPO = realpathSync(fileURLToPath(new URL("..", import.meta.url)));

function outsideRepo(file: string): string {
  const real = path.join(realpathSync(path.dirname(path.resolve(file))), path.basename(file));
  if (real.startsWith(REPO + path.sep)) throw new Error("That file is inside this repo. Put it somewhere outside, so it cannot be committed.");
  return real;
}

/** Readable by this person only, and never over a file that is there. */
function create(file: string, text: string): string {
  const real = outsideRepo(file);
  if (existsSync(real)) throw new Error(`${real} is already there. Give a new file name.`);
  writeFileSync(real, text, { mode: 0o600, flag: "wx" });
  return real;
}

async function list(file: string) {
  const source = attendanceSource();
  if (!source.api) throw new Error(missingKeyText(source.missing));
  // A fake API on this machine is a test. The real one needs the region's own id.
  if (process.env.ATTENDANCE_SOURCE === "bigquery" || apiBase().startsWith("https:")) ownRegion("The roster");
  const today = localToday(region.timezone);
  const found = await regionPax(source.api, { from: addDays(today, 1 - DAYS), to: today }, MIN_POSTS);
  if (!found.length) throw new Error("F3 Nation listed nobody. Nothing was written.");
  const real = create(file, rosterCsv(found));
  console.log(`${found.length} PAX with ${MIN_POSTS} or more posts in ${DAYS} days: ${real}`);
  if (found.length > ROSTER_MAX) console.log(`Add takes ${ROSTER_MAX} at most, so split it into files of that size.`);
  console.log("Delete rows and fix names there. The check column marks names to look at. Then run add.");
}

async function add(file: string, messages: string, address: string) {
  const site = new URL(address);
  if (site.protocol !== "https:" && site.hostname !== "localhost") throw new Error("The site address must start with https://");
  namedTarget();
  if (!isLocal()) ownRegion("The roster");
  const roster = readRoster(readFileSync(outsideRepo(file), "utf8"));
  await confirmTarget();
  const real = create(messages, "");

  let added = 0;
  const skipped: string[] = [];
  for (const { row, ...who } of roster) {
    const done = await addFromF3(getDb(), who, "system:roster-from-f3");
    if (!done.ok) {
      skipped.push(`  Row ${row}: ${done.reason}`);
      continue;
    }
    // Written at once: the link is shown nowhere else, so a run cut off keeps the ones it made.
    appendFileSync(real, `${who.name}\n${linkMessage(`${site.origin}/p/${done.token}`)}\n\n`);
    added++;
  }
  console.log(`Added ${added}. Skipped ${skipped.length}.`);
  if (skipped.length) console.log(skipped.join("\n"));
  console.log(`The messages to send are in ${real}. Anyone who has a link can log as that PAX. Delete the file once they are sent.`);
}

async function main() {
  const [verb, ...args] = process.argv.slice(2);
  if (verb === "list" && args.length === 1) await list(args[0]);
  else if (verb === "add" && args.length === 3) await add(args[0], args[1], args[2]);
  else throw new Error(`Usage:\n${USAGE}`);
  process.exit(0);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

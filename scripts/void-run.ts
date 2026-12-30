import { sinceOf, syncCredits, voidCredits } from "../app/lib/void-run";
import { getDb } from "../db/client";
import { confirmTarget, namedTarget, typeBack } from "../db/non-prod-guard";

// Undoes a bad run of the attendance credits. The rows stay, each with a void.
// Set the attendance mode to Off or Shadow first. A person runs it:
//   npm run void:run -- --actor system:attendance --since 2027-01-08T20:00:00-06:00

async function main() {
  const since = sinceOf(process.argv.slice(2));
  namedTarget();
  const db = getDb();
  const rows = await syncCredits(db, since);
  if (rows.length === 0) {
    console.log("No live credit from the attendance sync since then. Nothing was changed.");
    process.exit(0);
  }
  const points = rows.reduce((n, r) => n + r.points, 0);
  console.log(`${rows.length} credits for ${new Set(rows.map((r) => r.paxId)).size} PAX, ${points} points, since ${since.toISOString()}.`);
  console.log("A 6 Pack or Gauntlet one of these completed is taken back too.");
  await confirmTarget();
  await typeBack(`Type ${rows.length} to void them: `, String(rows.length));
  console.log(`Voided ${await voidCredits(db, rows)} of ${rows.length}.`);
  process.exit(0);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

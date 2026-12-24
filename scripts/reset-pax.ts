import { getDb } from "../db/client";
import { confirmTarget, namedTarget, typeBack } from "../db/non-prod-guard";
import { previewReset, resetPax, type Counts } from "../db/reset-pax";

// Clears every PAX before the 2027 season opens (docs/runbook.md, Clearing the
// test roster). It refuses once a public season is loaded.
//   npx tsx scripts/reset-pax.ts            shows the counts, changes nothing
//   npx tsx scripts/reset-pax.ts --clear    asks, then clears
const lines = (c: Counts) => Object.entries(c).map(([t, n]) => `  ${t}: ${n}`).join("\n");

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args[0] && args[0] !== "--clear")) throw new Error("Usage: npx tsx scripts/reset-pax.ts [--clear]");
  namedTarget();
  const db = getDb();
  const preview = await previewReset(db);
  console.log(`Would clear:\n${lines(preview.clear)}\nWould keep:\n${lines(preview.keep)}`);
  if (!args.length) return;

  await confirmTarget();
  const phrase = `clear ${preview.clear.pax} PAX`;
  await typeBack(`Type "${phrase}" to clear them for good: `, phrase);
  try {
    await resetPax(db, preview);
  } catch (e) {
    // The database's own reason, such as a lock timeout, is in the cause.
    const why = e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : String(e);
    throw new Error(`Nothing was cleared. ${why}\nRun it again without --clear to see the counts.`, { cause: e });
  }
  console.log("Cleared. The roster is empty, and every link and PAX sign-in has ended.");
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);

import { eq, like } from "drizzle-orm";
import { z } from "zod";
import { addDays, editableWindow, localToday } from "../app/lib/dates";
import { credit } from "../app/lib/ledger";
import { getDb } from "../db/client";
import { fakeDataTarget } from "../db/non-prod-guard";
import { loadScorecard, type LoadPlan } from "../db/scorecard-load";
import { SEASON_2027 } from "../db/scorecard-2027";
import { ao, pax, season } from "../db/schema";

// Invented PAX and AOs, for local work and the preview database only.
//   npm run seed:fake                      a season around today
//   npm run seed:fake -- --starts 2026-12-28   a public fake season that opens that day
const Args = z.object({ starts: z.iso.date("--starts must be YYYY-MM-DD").optional() });

const NAMES = [
  "Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot",
  "Golf", "Hotel", "India", "Juliet", "Kilo", "Lima",
];
const AOS = ["North", "South", "East"];

async function main() {
  const { starts: given } = Args.parse(
    process.argv[2] === "--starts" ? { starts: process.argv[3] } : {},
  );
  await fakeDataTarget();
  const db = getDb();
  const now = new Date();
  const today = localToday(SEASON_2027.timezone, now);
  const starts = given ?? addDays(today, -14);

  const plan: LoadPlan = {
    id: `fake-${starts}`,
    name: `Fake season from ${starts}`,
    startsOn: starts,
    endsOn: addDays(starts, 89),
    backfillDays: SEASON_2027.backfillDays,
    isPublic: true,
    ownDates: false,
    effectiveFrom: starts,
  };

  // Earlier fake seasons stop the day before this one, so this one is current.
  for (const old of await db.select().from(season).where(like(season.id, "fake-%"))) {
    if (old.id === plan.id || old.startsOn >= starts) continue;
    const lastLoggable = addDays(old.endsOn, old.backfillDays - 1);
    if (lastLoggable >= starts)
      await db
        .update(season)
        .set({ endsOn: addDays(starts, -old.backfillDays) })
        .where(eq(season.id, old.id));
  }

  const loaded = await loadScorecard(db, plan);
  console.log(`Season ${plan.id}: ${loaded.seasonAdded ? "created" : "already there"}.`);

  await db
    .insert(pax)
    .values(NAMES.map((n, i) => ({ id: `fake-pax-${i + 1}`, name: `Fake ${n}`, status: "active" as const })))
    .onConflictDoNothing();
  await db
    .insert(ao)
    .values(AOS.map((n, i) => ({ id: `fake-ao-${i + 1}`, name: `Fake AO ${n}` })))
    .onConflictDoNothing();

  const window = editableWindow({ ...plan }, today);
  if (window.from > window.to) {
    console.log(`The season opens ${starts}, so there is nothing to log yet.`);
    return;
  }
  let logged = 0;
  for (let p = 0; p < NAMES.length; p++) {
    for (let day = window.from, n = 0; day <= window.to; day = addDays(day, 1), n++) {
      if ((p + n) % 3 === 0) continue;
      const base = { paxId: `fake-pax-${p + 1}`, day, source: "pax" as const, actor: `pax:fake-pax-${p + 1}` };
      const result = await credit(
        db,
        { ...base, activityId: `${plan.id}-post`, aoId: `fake-ao-${(p % AOS.length) + 1}`, requestId: `${plan.id}-post-${p}-${day}` },
        now,
      );
      if (result.ok && !result.repeated) logged++;
      if (p % 2 === 0 && day === window.to) {
        const extra = await credit(db, { ...base, activityId: `${plan.id}-pre-party`, requestId: `${plan.id}-pre-${p}-${day}` }, now);
        if (extra.ok && !extra.repeated) logged++;
      }
    }
  }
  console.log(`Added ${logged} fake log entries for ${NAMES.length} invented PAX.`);
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);

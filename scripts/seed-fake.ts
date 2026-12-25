import { eq, like, notLike } from "drizzle-orm";
import { addDays, editableWindow, lastLoggableDay, localToday } from "../app/lib/dates";
import { credit } from "../app/lib/ledger";
import { reissueLink } from "../app/lib/pax-session";
import { getDb } from "../db/client";
import { fakeDataTarget } from "../db/non-prod-guard";
import { loadScorecard, type LoadPlan } from "../db/scorecard-load";
import { EXAMPLE_FILE, readSeasonFile } from "../db/season-file";
import { ao, pax, season } from "../db/schema";
import { dateFlag, readFlags } from "./flags";

// Invented PAX and AOs, for a database that holds fake seasons only: locally
// f3_challenges_fake (see the README), or the preview database.
//   npm run seed:fake                      a season around today
//   npm run seed:fake -- --starts 2026-12-28   a public fake season that opens that day
//   npm run seed:fake -- --file season.json    another scorecard than the example's
const USAGE = "npm run seed:fake [-- --starts 2026-12-28] [--file season.json]";

const NAMES = [
  "Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot",
  "Golf", "Hotel", "India", "Juliet", "Kilo", "Lima",
];
// The first three have no meeting days set, so they are offered every day, and
// the browser tests pick South and East on whatever day it is. The last two
// meet on set days, to try the log page's AO filter (they never get a post here).
const AOS: { name: string; meetsOn: number[] | null }[] = [
  { name: "North", meetsOn: null },
  { name: "South", meetsOn: null },
  { name: "East", meetsOn: null },
  { name: "West", meetsOn: [1, 3, 5] },
  { name: "Central", meetsOn: [2, 4, 6] },
];
const POST_AOS = AOS.filter((a) => a.meetsOn === null).length;

async function main() {
  const flags = readFlags(["starts", "file"], USAGE);
  const given = dateFlag("starts", flags.starts);
  const file = readSeasonFile(flags.file ?? EXAMPLE_FILE);
  await fakeDataTarget();
  const db = getDb();
  // Seasons never overlap, so fake ones cannot share a database with a
  // real one or the pilot. Checked before the trim below, which is the first write.
  const [real] = await db.select({ id: season.id }).from(season).where(notLike(season.id, "fake-%")).orderBy(season.id).limit(1);
  if (real)
    throw new Error(
      `This database holds season ${real.id}, so seed:fake wrote nothing. ` +
        "Fake data needs its own database: f3_challenges_fake locally (npm run db:fake:setup), or the preview database.",
    );
  const now = new Date();
  const today = localToday(file.season.timezone, now);
  const starts = given ?? addDays(today, -14);

  const plan: LoadPlan = {
    id: `fake-${starts}`,
    name: `Fake season from ${starts}`,
    startsOn: starts,
    endsOn: addDays(starts, 89),
    graceDays: file.season.graceDays,
    isPublic: true,
    ownDates: false,
    effectiveFrom: starts,
  };

  // Earlier fake seasons stop the day before this one, so this one is current.
  for (const old of await db.select().from(season).where(like(season.id, "fake-%"))) {
    if (old.id === plan.id || old.startsOn >= starts) continue;
    if (lastLoggableDay(old) >= starts)
      await db
        .update(season)
        .set({ endsOn: addDays(starts, -(old.graceDays + 1)) })
        .where(eq(season.id, old.id));
  }

  const loaded = await loadScorecard(db, plan, file);
  console.log(`Season ${plan.id}: ${loaded.seasonAdded ? "created" : "already there"}.`);

  await db
    .insert(pax)
    .values(NAMES.map((n, i) => ({ id: `fake-pax-${i + 1}`, name: `Fake ${n}`, status: "active" as const })))
    .onConflictDoNothing();
  await db
    .insert(ao)
    .values(AOS.map((a, i) => ({ id: `fake-ao-${i + 1}`, name: `Fake AO ${a.name}`, meetsOn: a.meetsOn })))
    .onConflictDoNothing();

  // A personal link for one fake PAX, to try the sign-in. Each run replaces the last.
  const token = await reissueLink(db, "fake-pax-1", "seed:fake");
  const site = process.env.BETTER_AUTH_URL || "http://localhost:3000";
  console.log(`Personal link for Fake Alpha: ${site}/p/${token}`);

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
        { ...base, activityId: `${plan.id}-post`, aoId: `fake-ao-${(p % POST_AOS) + 1}`, requestId: `${plan.id}-post-${p}-${day}` },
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

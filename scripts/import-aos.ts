import { isNull } from "drizzle-orm";
import { z } from "zod";
import { f3Settings, findAos, saveAos } from "../db/ao-import";
import { fillMeetingDays, meetingDays, SeriesEvent } from "../db/ao-schedule";
import { getDb } from "../db/client";
import { confirmTarget } from "../db/non-prod-guard";
import { ao } from "../db/schema";
import { addDays, localToday } from "../app/lib/dates";
import { f3FromEnv } from "../app/lib/f3-nation";
import { region } from "../app/lib/region";
import { readFlags } from "./flags";
import { ownRegion } from "./region/own";

// The workout list is public, but only F3_NATION_API_KEY shows workouts at private
// AOs. GET only.
const PAGE = 100;
const MAX_PAGES = 20;

// GET /v1/event lists each recurring event with its weekday. The list sits under "events".
const SeriesPage = z.object({ totalCount: z.number(), events: z.array(SeriesEvent) });

async function fetchSeries(index: number) {
  const url = new URL("https://api.f3nation.com/v1/event");
  url.search = new URLSearchParams({
    regionIds: String(f3Settings().regionOrgId),
    statuses: "active",
    pageSize: String(PAGE),
    pageIndex: String(index),
  }).toString();
  const res = await fetch(url, { headers: { Client: f3Settings().client } });
  if (!res.ok) throw new Error(`F3 Nation answered ${res.status}`);
  return SeriesPage.parse(await res.json());
}

async function main() {
  readFlags([], "npm run import:aos (it takes no flags)");
  f3Settings();
  ownRegion("Importing AOs");
  await confirmTarget();
  const today = localToday(region.timezone);
  const from = addDays(today, -90);

  const found = await findAos(f3FromEnv(), from, today);
  if (found.size === 0) throw new Error("F3 Nation listed no workouts. Nothing was written.");

  const db = getDb();
  const { added, linked, conflicts } = await saveAos(db, found);
  const skipped = found.size - added.length - linked.length - conflicts.length;
  console.log(
    `Found ${found.size} AOs. Added ${added.length}, linked ${linked.length} added by hand to their F3 id, skipped ${skipped} already here.`,
  );
  if (added.length) console.log(`Added: ${added.join(", ")}`);
  if (linked.length) console.log(`Linked: ${linked.join(", ")}`);
  if (conflicts.length)
    console.log(`Not added, the name has another F3 id here: ${conflicts.map((c) => `${c.name} (${c.orgId})`).join(", ")}`);

  // Meeting days fill only where an AO has none yet, so an organizer's choice stays.
  const series = [];
  for (let index = 0; index < MAX_PAGES; index++) {
    const page = await fetchSeries(index);
    series.push(...page.events);
    if ((index + 1) * PAGE >= page.totalCount) break;
  }
  const { filled, kept, notFound } = await fillMeetingDays(db, meetingDays(series));
  const unset = await db.$count(ao, isNull(ao.meetsOn));
  // A high unmatched count means the region filter was ignored and the list is not this region's.
  console.log(
    `Meeting days: filled ${filled}, kept ${kept} already set, ${notFound} matched no AO here, ${unset} AOs with no fixed day.`,
  );
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);

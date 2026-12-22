import { isNull } from "drizzle-orm";
import { z } from "zod";
import { fillMeetingDays, meetingDays, SeriesEvent } from "../db/ao-schedule";
import { getDb } from "../db/client";
import { confirmTarget } from "../db/non-prod-guard";
import { ao } from "../db/schema";
import { addDays } from "../app/lib/dates";
import { f3FromEnv } from "../app/lib/f3-nation";
import { readFlags } from "./flags";

// The workout list is public, but only F3_NATION_API_KEY shows workouts at private
// AOs. GET only. Region 35838 is Muletown.
const REGION = 35838;
const PAGE = 100;
const MAX_PAGES = 20;

// GET /v1/event lists each recurring event with its weekday. The list sits under "events".
const SeriesPage = z.object({ totalCount: z.number(), events: z.array(SeriesEvent) });

const Page = z.object({
  totalCount: z.number(),
  eventInstances: z.array(z.object({ orgId: z.number(), aoName: z.string() })),
});

function kindFor(name: string): "regular" | "black_ops" | "outpost" {
  if (/black ops|csaup/i.test(name)) return "black_ops";
  if (/outpost/i.test(name)) return "outpost";
  return "regular";
}

async function fetchPage(from: string, to: string, index: number) {
  const url = new URL("https://api.f3nation.com/v1/event-instance");
  url.search = new URLSearchParams({
    regionOrgId: String(REGION),
    startDate: from,
    startDateTo: to,
    pageSize: String(PAGE),
    pageIndex: String(index),
  }).toString();
  const res = await fetch(url, { headers: { Client: "iron-clad" } });
  if (!res.ok) throw new Error(`F3 Nation answered ${res.status}`);
  return Page.parse(await res.json());
}

async function fetchSeries(index: number) {
  const url = new URL("https://api.f3nation.com/v1/event");
  url.search = new URLSearchParams({
    regionIds: String(REGION),
    statuses: "active",
    pageSize: String(PAGE),
    pageIndex: String(index),
  }).toString();
  const res = await fetch(url, { headers: { Client: "iron-clad" } });
  if (!res.ok) throw new Error(`F3 Nation answered ${res.status}`);
  return SeriesPage.parse(await res.json());
}

async function main() {
  readFlags([], "npm run import:aos (it takes no flags)");
  await confirmTarget();
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
  }).format(new Date());
  const from = addDays(today, -90);

  const f3 = f3FromEnv();
  const found = new Map<number, string>();
  if (f3) {
    for (const e of await f3.events(from, today)) found.set(e.orgId, e.aoName);
  } else {
    for (let index = 0; index < MAX_PAGES; index++) {
      const page = await fetchPage(from, today, index);
      for (const e of page.eventInstances) found.set(e.orgId, e.aoName);
      if ((index + 1) * PAGE >= page.totalCount) break;
    }
  }
  if (found.size === 0) throw new Error("F3 Nation listed no workouts. Nothing was written.");

  const db = getDb();
  const added: string[] = [];
  for (const [orgId, name] of found) {
    // Skips an AO already here by F3 id, or by name in any letter case (ao_name_unq).
    const rows = await db
      .insert(ao)
      .values({ id: `f3-${orgId}`, name, kind: kindFor(name), f3OrgId: orgId })
      .onConflictDoNothing()
      .returning({ name: ao.name });
    added.push(...rows.map((r) => r.name));
  }
  console.log(`Found ${found.size} AOs. Added ${added.length}, skipped ${found.size - added.length} already here by F3 id or by name in any letter case.`);
  if (added.length) console.log(`Added: ${added.join(", ")}`);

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

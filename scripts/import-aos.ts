import { z } from "zod";
import { getDb } from "../db/client";
import { confirmTarget } from "../db/non-prod-guard";
import { ao } from "../db/schema";
import { addDays } from "../app/lib/dates";
import { readFlags } from "./flags";

// The workout list is public: no key, GET only. Region 35838 is Muletown.
const REGION = 35838;
const PAGE = 100;
const MAX_PAGES = 20;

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

async function main() {
  readFlags([], "npm run import:aos (it takes no flags)");
  await confirmTarget();
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
  }).format(new Date());
  const from = addDays(today, -90);

  const found = new Map<number, string>();
  for (let index = 0; index < MAX_PAGES; index++) {
    const page = await fetchPage(from, today, index);
    for (const e of page.eventInstances) found.set(e.orgId, e.aoName);
    if ((index + 1) * PAGE >= page.totalCount) break;
  }
  if (found.size === 0) throw new Error("F3 Nation listed no workouts. Nothing was written.");

  const db = getDb();
  let added = 0;
  for (const [orgId, name] of found) {
    // Skips an AO already here by F3 id, or by name in any letter case (ao_name_unq).
    const rows = await db
      .insert(ao)
      .values({ id: `f3-${orgId}`, name, kind: kindFor(name), f3OrgId: orgId })
      .onConflictDoNothing()
      .returning({ id: ao.id });
    added += rows.length;
  }
  console.log(`Found ${found.size} AOs. Added ${added}, skipped ${found.size - added} already here by F3 id or by name in any letter case.`);
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);

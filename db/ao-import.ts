import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { F3Api, F3Settings } from "../app/lib/f3-nation";
import { region } from "../app/lib/region";
import type { Db } from "./client";
import { ao } from "./schema";

const PAGE = 100;
const MAX_PAGES = 20;

const Page = z.object({
  totalCount: z.number(),
  eventInstances: z.array(z.object({ orgId: z.number(), aoName: z.string(), startDate: z.string() })),
});

/** The region file's F3 settings, or one plain line for the person running the import. */
export function f3Settings(f3 = region.f3): F3Settings {
  if (f3) return f3;
  throw new Error("This region has no F3 Nation settings (f3 is null in region.json). Add AOs by hand on the organizers' AOs page.");
}

/** By the words the region uses in its AO names, in any letter case. */
export function kindFor(name: string, f3: F3Settings): "regular" | "black_ops" | "outpost" {
  const has = (words: string[]) => words.some((w) => name.toLowerCase().includes(w.toLowerCase()));
  if (has(f3.blackOpsNames)) return "black_ops";
  if (has(f3.outpostNames)) return "outpost";
  return "regular";
}

async function publicPage(send: typeof fetch, from: string, to: string, index: number) {
  const url = new URL("https://api.f3nation.com/v1/event-instance");
  url.search = new URLSearchParams({
    regionOrgId: String(f3Settings().regionOrgId),
    startDate: from,
    startDateTo: to,
    pageSize: String(PAGE),
    pageIndex: String(index),
  }).toString();
  const res = await send(url, { headers: { Client: f3Settings().client } });
  if (!res.ok) throw new Error(`F3 Nation answered ${res.status}`);
  return Page.parse(await res.json());
}

type Workout = { orgId: number; aoName: string; day: string };

function newestFirst(workouts: Workout[]): Map<number, string> {
  const found = new Map<number, string>();
  for (const w of workouts.toSorted((a, b) => b.day.localeCompare(a.day)))
    if (!found.has(w.orgId)) found.set(w.orgId, w.aoName);
  return found;
}

/**
 * AO org id to name, for every AO with a workout from `from` to `to`. With a
 * keyed client private AOs are listed too; with null, only the public ones. The
 * newest workout comes first, so when F3 Nation made an AO again under a new id,
 * saveAos takes the one in use.
 */
export async function findAos(
  f3: Pick<F3Api, "events"> | null,
  from: string,
  to: string,
  send: typeof fetch = fetch,
): Promise<Map<number, string>> {
  if (f3) return newestFirst(await f3.events(from, to));
  const all: Workout[] = [];
  for (let index = 0; index < MAX_PAGES; index++) {
    const page = await publicPage(send, from, to, index);
    all.push(...page.eventInstances.map((e) => ({ ...e, day: e.startDate })));
    if ((index + 1) * PAGE >= page.totalCount) break;
  }
  return newestFirst(all);
}

/**
 * Adds the AOs not here yet. One added by hand has no F3 id, and the attendance
 * sync skips it, so a match by name in any letter case gets the id. An F3 id
 * already stored is never changed: when the name has another one, nothing is
 * written and the AO is in `conflicts`.
 */
export async function saveAos(db: Db, found: Map<number, string>): Promise<{ added: string[]; linked: string[]; conflicts: { orgId: number; name: string }[] }> {
  const added: string[] = [];
  const linked: string[] = [];
  const conflicts: { orgId: number; name: string }[] = [];
  for (const [orgId, name] of found) {
    if (await db.$count(ao, eq(ao.f3OrgId, orgId))) continue;
    const link = await db
      .update(ao)
      .set({ f3OrgId: orgId })
      .where(and(sql`lower(${ao.name}) = lower(${name})`, isNull(ao.f3OrgId)))
      .returning({ name: ao.name });
    linked.push(...link.map((r) => r.name));
    if (link.length) continue;
    // No row comes back when the name is linked to another F3 id (ao_name_unq).
    const rows = await db
      .insert(ao)
      .values({ id: `f3-${orgId}`, name, kind: kindFor(name, f3Settings()), f3OrgId: orgId })
      .onConflictDoNothing()
      .returning({ name: ao.name });
    added.push(...rows.map((r) => r.name));
    if (!rows.length) conflicts.push({ orgId, name });
  }
  return { added, linked, conflicts };
}

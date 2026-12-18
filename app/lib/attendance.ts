import { and, between, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { ao, eventAttendance, heartbeat, pax } from "@/db/schema";
import type { Candidate, KeyTest } from "./attendance-checks";
import { addDays } from "./dates";
import { F3Error, type F3Api, type F3Attendance, type F3Event } from "./f3-nation";

// The attendance sync in shadow mode. It reads F3 Nation and writes only to
// event_attendance, never to the ledger, so no point moves. Phase 11 credits
// from these rows once the key passes its test and shadow has run for a week.

/** Days the daily run covers, today included. Backblasts are often filed late. */
export const SYNC_DAYS = 14;
/** Days the key test covers. */
export const KEY_TEST_DAYS = 30;
/** More removals than this in one run looks like F3 Nation broke, not like edits. */
export const MAX_REMOVALS = 10;
export const HEARTBEAT_JOB = "attendance";

export type Role = F3Attendance["attendanceType"];
type Failed = { ok: false; reason: string };

export type SyncReport = {
  /** Workouts F3 Nation listed that were not closed. */
  workouts: number;
  closed: number;
  /** AOs F3 Nation listed that no AO here carries the F3 id of. Their workouts are skipped. */
  unknownAos: { orgId: number; name: string }[];
  /** Rows for linked PAX in this run, then how many of them were new. */
  rows: number;
  added: number;
  removed: number;
  /** Rows for F3 users no PAX is linked to. Counted, never stored. */
  unlinked: number;
};
export type SyncResult = ({ ok: true } & SyncReport) | Failed;

const live = (e: F3Event) => e.isActive && e.seriesException !== "closed";
const reasonOf = (e: unknown) => (e instanceof F3Error ? e.message : "The call to F3 Nation failed.");

/** Every listed workout's actual attendance, at most five calls at once. Planned rows are dropped. */
async function attendanceFor(api: F3Api, events: F3Event[]) {
  const lists = await Promise.all(events.map((e) => api.attendance(e.id)));
  return new Map(events.map((e, i) => [e.id, lists[i].filter((r) => !r.isPlanned)]));
}

type Key = { eventInstanceId: number; paxId: string; role: Role };
const keyOf = (r: Key) => `${r.eventInstanceId}|${r.paxId}|${r.role}`;

/**
 * Brings event_attendance in line with F3 Nation for `from` to `to`. Everything
 * is read first. If the list is empty, any call fails, a response changed shape,
 * or more than MAX_REMOVALS rows would go, nothing is written and the reason
 * comes back. A row is matched on workout, PAX and role, never on F3's
 * attendance id, which a backblast edit replaces.
 */
export async function syncAttendance(db: Db, api: F3Api, range: { from: string; to: string }): Promise<SyncResult> {
  let events: F3Event[];
  let found: Map<number, F3Attendance[]>;
  try {
    events = (await api.events(range.from, range.to)).filter((e) => e.day >= range.from && e.day <= range.to);
    if (events.length === 0)
      return { ok: false, reason: `F3 Nation listed no workouts from ${range.from} to ${range.to}. Nothing was changed.` };
    found = await attendanceFor(api, events.filter(live));
  } catch (e) {
    return { ok: false, reason: `${reasonOf(e)} Nothing was changed.` };
  }

  return db.transaction(async (tx): Promise<SyncResult> => {
    // One run at a time, so two runs that overlap cannot both count removals.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('attendance-sync', 0))`);
    const aoByOrg = new Map(
      (await tx.select({ id: ao.id, orgId: ao.f3OrgId }).from(ao).where(isNotNull(ao.f3OrgId))).map((r) => [r.orgId!, r.id]),
    );
    const paxByUser = new Map(
      (await tx.select({ id: pax.id, userId: pax.f3UserId }).from(pax).where(isNotNull(pax.f3UserId))).map((r) => [r.userId!, r.id]),
    );

    const unknown = new Map<number, string>();
    const looked = new Set<number>(); // workouts whose attendance this run read and can store
    const listedLive = new Set<number>();
    const seen = new Map<string, typeof eventAttendance.$inferInsert>();
    let unlinked = 0;
    for (const e of events.filter(live)) {
      listedLive.add(e.id);
      const aoId = aoByOrg.get(e.orgId);
      if (!aoId) {
        unknown.set(e.orgId, e.aoName);
        continue;
      }
      looked.add(e.id);
      for (const r of found.get(e.id) ?? []) {
        const paxId = paxByUser.get(r.userId);
        if (!paxId) {
          unlinked++;
          continue;
        }
        const row = { eventInstanceId: e.id, paxId, aoId, eventDate: e.day, role: r.attendanceType };
        seen.set(keyOf(row), row);
      }
    }

    // A stored row goes when its workout was read and no longer has it, or when
    // the workout is gone, closed or no longer active. A workout at an AO that
    // is not matched here was not read, so its rows are left as they are.
    const stored = await tx
      .select()
      .from(eventAttendance)
      .where(and(between(eventAttendance.eventDate, range.from, range.to), isNull(eventAttendance.removedAt)));
    const gone = stored.filter(
      (r) => !seen.has(keyOf(r)) && (looked.has(r.eventInstanceId) || !listedLive.has(r.eventInstanceId)),
    );
    if (gone.length > MAX_REMOVALS)
      return {
        ok: false,
        reason: `${gone.length} attendance rows would be removed in one run, more than ${MAX_REMOVALS}. Nothing was changed. Check the backblasts on F3 Nation.`,
      };

    let added = 0;
    if (seen.size) {
      const written = await tx
        .insert(eventAttendance)
        .values([...seen.values()])
        .onConflictDoUpdate({
          target: [eventAttendance.eventInstanceId, eventAttendance.paxId, eventAttendance.role],
          // Seen again: only lastSeenAt moves, unless the row had gone and came back.
          set: {
            lastSeenAt: sql`now()`,
            removedAt: null,
            aoId: sql`excluded.ao_id`,
            eventDate: sql`excluded.event_date`,
          },
        })
        // A row Postgres inserted, rather than updated, has no xmax.
        .returning({ inserted: sql<boolean>`xmax = 0` });
      added = written.filter((w) => w.inserted).length;
    }
    for (const r of gone) {
      await tx
        .update(eventAttendance)
        .set({ removedAt: sql`now()` })
        .where(
          and(
            eq(eventAttendance.eventInstanceId, r.eventInstanceId),
            eq(eventAttendance.paxId, r.paxId),
            eq(eventAttendance.role, r.role),
          ),
        );
    }

    return {
      ok: true,
      workouts: listedLive.size,
      closed: events.length - listedLive.size,
      unknownAos: [...unknown].map(([orgId, name]) => ({ orgId, name })),
      rows: seen.size,
      added,
      removed: gone.length,
      unlinked,
    };
  });
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the heartbeat row says about a run: counts and AO names, never a PAX. */
const MODE_NAME: Record<SyncStatus["mode"], string> = { off: "Off", shadow: "Shadow", on: "On" };

export function syncSummary(mode: SyncStatus["mode"], r: SyncReport): string {
  const parts = [
    `${MODE_NAME[mode]}: ${plural(r.workouts, "workout", "workouts")}`,
    `${plural(r.rows, "row", "rows")} for linked PAX (${r.added} new)`,
    `${r.removed} removed`,
    `${plural(r.unlinked, "row", "rows")} for F3 users not linked`,
  ];
  let text = `${parts.join(", ")}.`;
  if (r.unknownAos.length) {
    const names = r.unknownAos.map((a) => `${a.name} (${a.orgId})`).join(", ");
    text += ` Not matched to an AO here, so skipped: ${names}.`;
  }
  return text.length > 600 ? `${text.slice(0, 597)}...` : text;
}

export async function recordRun(db: Db, detail: string) {
  await db
    .insert(heartbeat)
    .values({ job: HEARTBEAT_JOB, detail })
    .onConflictDoUpdate({ target: heartbeat.job, set: { at: sql`now()`, detail } });
}

// ---------------------------------------------------------------------------
// The key test, run by an organizer before shadow mode starts. The go or no-go
// lines are in attendance-checks.ts.

export type KeyTestResult = ({ ok: true } & KeyTest) | Failed;

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Reads F3 Nation only. Returns totals, never a name. */
export async function keyTest(api: F3Api, range: { from: string; to: string }): Promise<KeyTestResult> {
  const none = { counted: 0, withRows: 0, medianRatio: null, oneQ: 0, nameConflicts: 0 };
  try {
    const events = (await api.events(range.from, range.to)).filter(
      (e) => live(e) && e.paxCount !== null && e.paxCount > 0,
    );
    const found = await attendanceFor(api, events);
    const ids = new Map<string, Set<number>>();
    const ratios: number[] = [];
    let withRows = 0;
    let oneQ = 0;
    for (const e of events) {
      const rows = found.get(e.id) ?? [];
      if (rows.length) withRows++;
      ratios.push(rows.length / e.paxCount!);
      if (rows.filter((r) => r.attendanceType === "q").length === 1) oneQ++;
      for (const r of rows) {
        const name = r.user.f3Name?.trim().toLowerCase();
        if (!name) continue;
        const set = ids.get(name) ?? new Set<number>();
        set.add(r.userId);
        ids.set(name, set);
      }
    }
    const nameConflicts = [...ids.values()].filter((s) => s.size > 1).length;
    return { ok: true, counted: events.length, withRows, medianRatio: median(ratios), oneQ, nameConflicts, shapeOk: true };
  } catch (e) {
    if (e instanceof F3Error && e.shape) return { ok: true, ...none, shapeOk: false };
    return { ok: false, reason: reasonOf(e) };
  }
}

// ---------------------------------------------------------------------------
// Linking PAX to their F3 user id, which an organizer confirms pair by pair.

/**
 * F3 users at the region's workouts in the range who are not linked to a PAX,
 * by F3 name. Shown to an organizer and never stored.
 */
export async function unlinkedUsers(
  db: Db,
  api: F3Api,
  range: { from: string; to: string },
): Promise<({ ok: true; candidates: Candidate[] }) | Failed> {
  try {
    const events = (await api.events(range.from, range.to)).filter(live);
    const found = await attendanceFor(api, events);
    const linked = new Set(
      (await db.select({ userId: pax.f3UserId }).from(pax).where(isNotNull(pax.f3UserId))).map((r) => r.userId),
    );
    const byUser = new Map<number, Candidate>();
    for (const rows of found.values()) {
      for (const r of new Map(rows.map((x) => [x.userId, x])).values()) {
        const name = r.user.f3Name?.trim();
        if (!name || linked.has(r.userId)) continue;
        const c = byUser.get(r.userId) ?? { userId: r.userId, f3Name: name, workouts: 0 };
        c.workouts++;
        byUser.set(r.userId, c);
      }
    }
    const candidates = [...byUser.values()].sort((a, b) => a.f3Name.localeCompare(b.f3Name));
    return { ok: true, candidates };
  } catch (e) {
    return { ok: false, reason: reasonOf(e) };
  }
}

// ---------------------------------------------------------------------------
// What the organizer page compares during shadow mode.

export type Comparison = { matched: number; unmatched: number; rowsOnly: number };

/**
 * For linked PAX, from `from` to `to`: self-logged posts at an AO with a
 * matching attendance row, those without one, and attendance rows with no
 * self-logged post. A match is the same PAX, AO and day.
 */
export async function compare(db: Db, seasonId: string, range: { from: string; to: string }): Promise<Comparison> {
  const result = await db.execute<{ matched: number; unmatched: number; rows_only: number }>(sql`
    with posts as (
      select distinct e.pax_id, e.ao_id, e.activity_date as day
      from ledger_entry e
      join activity a on a.id = e.activity_id
      join pax p on p.id = e.pax_id
      where e.kind = 'credit' and e.source = 'pax' and e.season_id = ${seasonId}
        and a.is_post and a.ao_kind is not null and p.f3_user_id is not null
        and e.activity_date between ${range.from} and ${range.to}
        and not exists (select 1 from ledger_entry v where v.voids_id = e.id)
    ), rows as (
      select distinct pax_id, ao_id, event_date as day
      from event_attendance
      where removed_at is null and event_date between ${range.from} and ${range.to}
    )
    select
      (select count(*) from posts p where exists (select 1 from rows r where r.pax_id = p.pax_id and r.ao_id = p.ao_id and r.day = p.day))::int as matched,
      (select count(*) from posts p where not exists (select 1 from rows r where r.pax_id = p.pax_id and r.ao_id = p.ao_id and r.day = p.day))::int as unmatched,
      (select count(*) from rows r where not exists (select 1 from posts p where r.pax_id = p.pax_id and r.ao_id = p.ao_id and r.day = p.day))::int as rows_only
  `);
  const [row] = result.rows;
  return { matched: row.matched, unmatched: row.unmatched, rowsOnly: row.rows_only };
}

/** The days the daily run covers, ending `today`. */
export const syncRange = (today: string) => ({ from: addDays(today, 1 - SYNC_DAYS), to: today });
export const keyTestRange = (today: string) => ({ from: addDays(today, 1 - KEY_TEST_DAYS), to: today });

// ---------------------------------------------------------------------------
// The line on every organizer page.

/** A daily job is late after this many hours. Vercel runs it once a day, give or take an hour. */
const STALE_HOURS = 26;

export type SyncStatus = { mode: "off" | "shadow" | "on"; ageHours: number | null; stale: boolean; detail: string | null };

export function syncStatusOf(
  mode: SyncStatus["mode"],
  row: { at: Date; detail: string | null } | undefined,
  now: Date,
): SyncStatus {
  if (!row) return { mode, ageHours: null, stale: false, detail: null };
  const hours = Math.max(0, (now.getTime() - row.at.getTime()) / 3_600_000);
  return { mode, ageHours: Math.floor(hours), stale: hours > STALE_HOURS, detail: row.detail };
}

export async function syncStatus(db: Db, mode: SyncStatus["mode"], now = new Date()): Promise<SyncStatus> {
  const [row] = await db.select().from(heartbeat).where(eq(heartbeat.job, HEARTBEAT_JOB));
  return syncStatusOf(mode, row, now);
}

/** One sentence for the organizer banner. Red only when a run that should have happened did not. */
export function syncBanner(s: SyncStatus | "unreadable"): { text: string; red: boolean } {
  if (s === "unreadable") return { text: "The attendance sync status could not be read.", red: true };
  if (s.mode === "off") return { text: "Attendance sync is off.", red: false };
  if (s.ageHours === null) return { text: "No attendance sync has run yet. It runs once a day, about 8 pm Central.", red: false };
  const ago = s.ageHours === 0 ? "under an hour ago" : `${plural(s.ageHours, "hour", "hours")} ago`;
  return s.stale
    ? { text: `Last attendance sync: ${ago}. Check the attendance page.`, red: true }
    : { text: `Last attendance sync: ${ago}.`, red: false };
}

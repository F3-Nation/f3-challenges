import { createHash } from "node:crypto";
import { and, asc, between, desc, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { ao, attendanceHold, eventAttendance, heartbeat, pax, season, type HeldWorkout } from "@/db/schema";
import type { Candidate, KeyTest } from "./attendance-checks";
import { addDays, localTime } from "./dates";
import { shortDay } from "./log-lines";
import { likelyLinks, sureLinks, typedPax } from "./f3-match";
import { F3Error, type F3Api, type F3Attendance, type F3Event } from "./f3-nation";
import { region } from "./region";

// The attendance sync. It reads F3 Nation and writes only to event_attendance,
// never to the ledger, so in shadow mode no point moves. When the season's mode
// is on, attendance-credit.ts credits from these rows after each run.

/** Days the daily run covers, today included. Backblasts are often filed late. */
export const SYNC_DAYS = 14;
/** Days the key test covers. */
export const KEY_TEST_DAYS = 30;
/** Days Find F3 names covers when one query reads them all. The API takes a call for each workout, so it gets SYNC_DAYS. */
const FIND_DAYS = 90;
/**
 * More removals than this in one run looks like F3 Nation broke, not like edits.
 * Such a run changes nothing and holds the set for an organizer to accept once.
 */
export const MAX_REMOVALS = 10;
export const HEARTBEAT_JOB = "attendance";
/** The heartbeat row for the latest failed run: when, and why in plain words. */
export const FAILED_JOB = "attendance-failed";

export type Role = F3Attendance["attendanceType"];
export type Failed = { ok: false; reason: string };

export type SyncReport = {
  /** Workouts F3 Nation listed that were not closed. */
  workouts: number;
  closed: number;
  /** AOs F3 Nation listed that no AO here carries the F3 id of. Their workouts are skipped. */
  unknownAos: { orgId: number; name: string }[];
  /** Rows for PAX in this run, then how many of them were new. */
  rows: number;
  added: number;
  removed: number;
  /** Rows for F3 users no PAX is linked to. Counted, never stored. */
  unlinked: number;
};
export type SyncResult = ({ ok: true } & SyncReport) | Failed;

export const live = (e: F3Event) => e.isActive && e.seriesException !== "closed";

/** Next steps when trying again later is the step, for an organizer and for the daily run. */
export const LATER = { action: "Try again in a few minutes.", run: "The next daily run tries again." } as const;

/**
 * A failure in plain words: what happened, then `changed` (if any), then the
 * next step. The path and status go to the server log, never to the page.
 */
function reasonOf(e: unknown, later: string, changed = ""): string {
  const what = e instanceof F3Error ? e.message : "The call to F3 Nation failed.";
  const next = e instanceof F3Error ? (e.next ?? later) : later;
  console.error(`F3 Nation: ${e instanceof F3Error ? e.detail : String((e as Error)?.name ?? e)}`);
  return [what, changed, next].filter(Boolean).join(" ");
}

/** Every listed workout's actual attendance, at most five calls at once. Planned rows are dropped. */
async function attendanceFor(api: F3Api, events: F3Event[]) {
  const lists = await Promise.all(events.map((e) => api.attendance(e.id)));
  return new Map(events.map((e, i) => [e.id, lists[i].filter((r) => !r.isPlanned)]));
}

type Key = { eventInstanceId: number; paxId: string; role: Role };
const keyOf = (r: Key) => `${r.eventInstanceId}|${r.paxId}|${r.role}`;

type Range = { from: string; to: string };
export type AttendanceRead = { ok: true; range: Range; events: F3Event[]; found: Map<number, F3Attendance[]> };

/**
 * Brings event_attendance in line with F3 Nation for `from` to `to`. Everything
 * is read first. If the list is empty, any call fails, or a response changed
 * shape, nothing is written and the reason comes back. If more than
 * MAX_REMOVALS rows would go, nothing is written either, unless an organizer
 * accepted exactly that set (see holdRemovals): the set is held for them
 * instead. A row is matched on workout, PAX and role, never on F3's attendance
 * id, which a backblast edit replaces.
 */
export async function syncAttendance(db: Db, api: F3Api, range: Range): Promise<SyncResult> {
  const read = await readAttendance(api, range);
  return read.ok ? db.transaction((tx) => applyAttendance(tx, read)) : read;
}

/** The first half of `syncAttendance`: reads F3 Nation and touches no database. `later` is the next step after a failure. */
export async function readAttendance(api: F3Api, range: Range, later: string = LATER.run): Promise<AttendanceRead | Failed> {
  try {
    const events = (await api.events(range.from, range.to)).filter((e) => e.day >= range.from && e.day <= range.to);
    if (events.length === 0)
      return {
        ok: false,
        reason: `F3 Nation listed no workouts from ${shortDay(range.from)} to ${shortDay(range.to)}. Nothing was changed. ${later}`,
      };
    return { ok: true, range, events, found: await attendanceFor(api, events.filter(live)) };
  } catch (e) {
    return { ok: false, reason: reasonOf(e, later, "Nothing was changed.") };
  }
}

/** The second half: writes what was read, in the caller's transaction. */
export async function applyAttendance(tx: Tx, { range, events, found }: AttendanceRead): Promise<SyncResult> {
  // One run at a time, so two runs that overlap cannot both count removals.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('attendance-sync', 0))`);
  const aoByOrg = new Map(
    (await tx.select({ id: ao.id, orgId: ao.f3OrgId }).from(ao).where(isNotNull(ao.f3OrgId))).map((r) => [r.orgId!, r.id]),
  );
  const roster = await tx.select({ id: pax.id, name: pax.name, status: pax.status, userId: pax.f3UserId }).from(pax);
  const paxByUser = new Map(roster.flatMap((p) => (p.userId === null ? [] : [[p.userId, p.id]])));
  const stored = await tx
    .select()
    .from(eventAttendance)
    .where(and(between(eventAttendance.eventDate, range.from, range.to), isNull(eventAttendance.removedAt)));
  const kept = new Set(stored.map(keyOf));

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
    // A PAX with no F3 account counts when their name is typed on the backblast.
    // Once linked, they keep the rows they got that way.
    for (const p of typedPax(roster, e, found.get(e.id) ?? [], region.region)) {
      const row = { eventInstanceId: e.id, paxId: p.id, aoId, eventDate: e.day, role: "pax" as const };
      if (p.userId === null ? p.status === "active" : kept.has(keyOf(row))) seen.set(keyOf(row), row);
    }
  }

  // A stored row goes when its workout was read and no longer has it, or when
  // the workout is gone, closed or no longer active. A workout at an AO that
  // is not matched here was not read, so its rows are left as they are.
  const gone = stored.filter(
    (r) => !seen.has(keyOf(r)) && (looked.has(r.eventInstanceId) || !listedLive.has(r.eventInstanceId)),
  );
  if (gone.length > MAX_REMOVALS && !(await accepted(tx, gone))) {
    await holdRemovals(tx, gone, range);
    return {
      ok: false,
      reason: `${gone.length} attendance rows would be removed in one run, more than ${MAX_REMOVALS}. Nothing was changed. An organizer can check the workouts and accept the removals on the attendance page.`,
    };
  }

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
  await settleHolds(tx, range);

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
}

// ---------------------------------------------------------------------------
// Removals held for an organizer. A Q who files a backblast on the wrong
// workout and then deletes it can take more than MAX_REMOVALS rows with it, and
// no fix on F3 Nation brings them back. An organizer checks the workouts and
// accepts the set once. Only a run that finds exactly that set removes it. The
// nightly run and each piece of Credit back cover different days, so each can
// have its own set waiting, and a run leaves the sets of other days alone.

type Gone = Key & { aoId: string; eventDate: string };

/**
 * The same set of rows gives the same hash, in any order. The AO and day are in
 * it, because an organizer accepts a workout by the AO and day on the page, and
 * F3 Nation can move that workout.
 */
const fingerprintOf = (rows: Gone[]) =>
  createHash("sha256").update(rows.map((r) => `${keyOf(r)}|${r.aoId}|${r.eventDate}`).sort().join("\n")).digest("hex");

async function accepted(tx: Tx, gone: Gone[]): Promise<boolean> {
  const [held] = await tx.select({ at: attendanceHold.acceptedAt }).from(attendanceHold).where(eq(attendanceHold.fingerprint, fingerprintOf(gone)));
  return Boolean(held?.at);
}

const inRange = (range: Range) => (w: HeldWorkout) => w.day >= range.from && w.day <= range.to;
const dropHolds = (tx: Tx, fingerprints: string[]) =>
  tx.delete(attendanceHold).where(inArray(attendanceHold.fingerprint, fingerprints));

/**
 * After a good run over `range`: every removal in it is done, so a held set with
 * a day in it, accepted or not, can never be found whole again. A set from
 * before the season goes too, because no run covers its days.
 */
async function settleHolds(tx: Tx, range: Range) {
  const holds = await tx.select().from(attendanceHold);
  if (!holds.length) return;
  const [current] = await tx
    .select({ startsOn: season.startsOn })
    .from(season)
    .where(lte(season.startsOn, range.to))
    .orderBy(desc(season.startsOn))
    .limit(1);
  const first = current && current.startsOn < range.from ? current.startsOn : range.from;
  const over = holds.filter((h) => h.workouts.some(inRange(range)) || h.workouts.every((w) => w.day < first));
  await dropHolds(tx, over.map((h) => h.fingerprint));
}

/**
 * Keeps a refused set, by AO and day, in place of the sets held for days inside
 * `range`. A set seen again keeps its acceptance, if any. So does an accepted
 * set of fewer days that is still gone: it is waiting for a run over those days.
 */
async function holdRemovals(tx: Tx, gone: Gone[], range: Range) {
  const fingerprint = fingerprintOf(gone);
  const names = new Map(
    (await tx.select({ id: ao.id, name: ao.name }).from(ao).where(inArray(ao.id, [...new Set(gone.map((r) => r.aoId))]))).map((a) => [a.id, a.name]),
  );
  const byWorkout = new Map<number, HeldWorkout>();
  for (const r of gone) {
    const w = byWorkout.get(r.eventInstanceId) ?? { aoName: names.get(r.aoId) ?? "An AO", day: r.eventDate, rows: 0 };
    w.rows++;
    byWorkout.set(r.eventInstanceId, w);
  }
  const workouts = [...byWorkout.values()].sort((a, b) => a.day.localeCompare(b.day) || a.aoName.localeCompare(b.aoName));
  const stillGone = (h: typeof attendanceHold.$inferSelect) => {
    const days = h.workouts.map((w) => w.day).sort();
    return fingerprintOf(gone.filter((r) => r.eventDate >= days[0] && r.eventDate <= days[days.length - 1])) === h.fingerprint;
  };
  const replaced = (await tx.select().from(attendanceHold)).filter(
    (h) => h.fingerprint !== fingerprint && h.workouts.every(inRange(range)) && !(h.acceptedAt && stillGone(h)),
  );
  await dropHolds(tx, replaced.map((h) => h.fingerprint));
  await tx
    .insert(attendanceHold)
    .values({ fingerprint, rows: gone.length, workouts })
    .onConflictDoUpdate({ target: attendanceHold.fingerprint, set: { heldAt: sql`now()` } });
}

export type Hold = { fingerprint: string; rows: number; workouts: HeldWorkout[]; heldAt: Date; accepted: boolean };

/** The held sets, oldest first, for the attendance page. */
export async function removalHolds(db: Db): Promise<Hold[]> {
  const rows = await db.select().from(attendanceHold).orderBy(asc(attendanceHold.heldAt), asc(attendanceHold.fingerprint));
  return rows.map(({ fingerprint, rows, workouts, heldAt, acceptedAt }) => ({ fingerprint, rows, workouts, heldAt, accepted: acceptedAt !== null }));
}

/**
 * An organizer accepts the set they were shown. A second press finds it done.
 * A set that has changed since is not accepted: the page shows the new one.
 */
export async function acceptRemovals(db: Db, fingerprint: string, actor: string): Promise<boolean> {
  const rows = await db
    .update(attendanceHold)
    .set({ acceptedAt: sql`coalesce(${attendanceHold.acceptedAt}, now())`, acceptedBy: sql`coalesce(${attendanceHold.acceptedBy}, ${actor})` })
    .where(eq(attendanceHold.fingerprint, fingerprint))
    .returning({ fingerprint: attendanceHold.fingerprint });
  return rows.length > 0;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the heartbeat row says about a run: counts and AO names, never a PAX. */
const MODE_NAME: Record<Mode, string> = { off: "Off", shadow: "Shadow", on: "On" };

/** `extra` is a sentence about the credits, in on mode only. */
export function syncSummary(mode: Mode, r: SyncReport, extra = ""): string {
  const parts = [
    `${MODE_NAME[mode]}: ${plural(r.workouts, "workout", "workouts")}`,
    `${plural(r.rows, "row", "rows")} for PAX (${r.added} new)`,
    `${r.removed} removed`,
    `${plural(r.unlinked, "row", "rows")} for F3 users not linked`,
  ];
  let text = `${parts.join(", ")}.${extra && ` ${extra}`}`;
  if (r.unknownAos.length) {
    const names = r.unknownAos.map((a) => `${a.name} (${a.orgId})`).join(", ");
    text += ` Not matched to an AO here, so skipped: ${names}.`;
  }
  return text.length > 600 ? `${text.slice(0, 597)}...` : text;
}

const beat = (db: Db, job: string, detail: string) =>
  db
    .insert(heartbeat)
    .values({ job, detail })
    .onConflictDoUpdate({ target: heartbeat.job, set: { at: sql`now()`, detail } });

export const recordRun = (db: Db, detail: string) => beat(db, HEARTBEAT_JOB, detail);
/** The reason is plain words with no key and no PAX, as syncAttendance gives it. */
export const recordFailure = (db: Db, reason: string) => beat(db, FAILED_JOB, reason);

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

/**
 * Reads F3 Nation only. Returns totals, never a name. An answer this app cannot
 * read fails the whole test, as Find F3 names does: there are no totals to show.
 */
export async function keyTest(api: F3Api, range: { from: string; to: string }): Promise<KeyTestResult> {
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
    return { ok: true, counted: events.length, withRows, medianRatio: median(ratios), oneQ, nameConflicts };
  } catch (e) {
    return { ok: false, reason: reasonOf(e, LATER.action) };
  }
}

// ---------------------------------------------------------------------------
// Linking PAX to their F3 user id, which an organizer confirms pair by pair.

/**
 * Links each PAX whose name is the only match for one F3 account tied to the
 * region, and returns how many. It leaves alone anyone an organizer unlinked.
 */
export async function linkByName(db: Db, api: F3Api): Promise<number> {
  if (!api.people) return 0;
  const people = await api.people();
  const roster = await db.select({ id: pax.id, name: pax.name, status: pax.status, userId: pax.f3UserId, off: pax.f3LinkOff }).from(pax);
  const open = new Set(roster.filter((p) => p.userId === null && p.status === "active" && !p.off).map((p) => p.id));
  const linked = new Set(roster.flatMap((p) => p.userId ?? []));
  let done = 0;
  for (const { paxId, userId } of sureLinks(roster, open, people, linked, region.region)) {
    // Checked again in the write: an organizer may have linked either one since.
    const rows = await db
      .update(pax)
      .set({ f3UserId: userId })
      .where(
        and(eq(pax.id, paxId), isNull(pax.f3UserId), eq(pax.f3LinkOff, false), sql`not exists (select 1 from pax other where other.f3_user_id = ${userId})`),
      )
      .returning({ id: pax.id });
    done += rows.length;
  }
  return done;
}

/** The days Find F3 names looks at, ending `today`. */
export const findRange = (api: F3Api, today: string) => ({ from: addDays(today, 1 - (api.people ? FIND_DAYS : SYNC_DAYS)), to: today });

/**
 * F3 users at the region's workouts in the range who are not linked to a PAX,
 * by F3 name, with the PAX each may be. Shown to an organizer and never stored.
 */
export async function unlinkedUsers(
  db: Db,
  api: F3Api,
  range: { from: string; to: string },
): Promise<({ ok: true; candidates: Candidate[] }) | Failed> {
  try {
    const events = (await api.events(range.from, range.to)).filter(live);
    const found = await attendanceFor(api, events);
    const roster = await db.select({ id: pax.id, name: pax.name, status: pax.status, userId: pax.f3UserId }).from(pax);
    const linked = new Set(roster.map((p) => p.userId));
    const at = new Map<number, Set<number>>();
    const typedAt = new Map<string, Set<number>>();
    const byUser = new Map<number, Candidate>();
    for (const e of events) {
      const rows = found.get(e.id) ?? [];
      for (const p of typedPax(roster, e, rows, region.region))
        if (p.userId === null && p.status !== "hidden") typedAt.set(p.id, (typedAt.get(p.id) ?? new Set()).add(e.id));
      for (const r of new Map(rows.map((x) => [x.userId, x])).values()) {
        const name = r.user.f3Name?.trim();
        if (!name || linked.has(r.userId)) continue;
        const c = byUser.get(r.userId) ?? { userId: r.userId, f3Name: name, workouts: 0 };
        c.workouts++;
        byUser.set(r.userId, c);
        at.set(r.userId, (at.get(r.userId) ?? new Set()).add(e.id));
      }
    }
    const likely = likelyLinks(at, typedAt);
    const candidates = [...byUser.values()].map((c) => ({ ...c, ...(likely.has(c.userId) && { likely: likely.get(c.userId) }) })).sort((a, b) => a.f3Name.localeCompare(b.f3Name));
    return { ok: true, candidates };
  } catch (e) {
    return { ok: false, reason: reasonOf(e, LATER.action) };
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
// The sync status, for the notice on Home and the line on the Attendance page.

/** A daily job is late after this many hours. An EventBridge schedule runs it once a day. */
const STALE_HOURS = 26;
/** When the daily run happens there, in words. The EventBridge schedule in infra/stack/main.tf says 02:00 UTC. */
export function runsAt(timezone: string, year = new Date().getUTCFullYear()): string {
  // January and July: one of them is daylight time wherever clocks change, and it is the later hour.
  const [standard, daylight] = [0, 6]
    .map((month) => localClock(new Date(Date.UTC(year, month, 15, 2)), timezone))
    .sort((a, b) => a.minutes - b.minutes);
  const zone = new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "longGeneric" })
    .formatToParts(new Date())
    .find((p) => p.type === "timeZoneName")!
    .value.replace(/( Standard)? Time$/, "");
  return `about ${standard.text} ${zone}${standard.text === daylight.text ? "" : `, ${daylight.text} in daylight time`}`;
}

/** The time of day there, such as "8 pm", and its minutes since midnight. */
function localClock(at: Date, timezone: string) {
  const text = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" }).format(at);
  const [, hour, minute, half] = /^(\d+):(\d+)\s([AP]M)$/.exec(text)!;
  return {
    text: `${hour}${minute === "00" ? "" : `:${minute}`} ${half.toLowerCase()}`,
    minutes: (Number(hour) % 12) * 60 + Number(minute) + (half === "PM" ? 720 : 0),
  };
}

type Mode = "off" | "shadow" | "on";
type Beat = { at: Date; detail: string | null };

export type SyncStatus = {
  mode: Mode;
  /** When the mode was last switched. */
  since: Date;
  /** The last good run, at any time. */
  lastRun: Beat | null;
  /** The latest failed run, only when it came after the last good one. */
  failed: Beat | null;
  /** Hours since the last good run, or since the mode was switched, whichever is later. */
  quietHours: number;
  /** No good run since the mode was switched. */
  none: boolean;
  /** Not off, and quiet for more than STALE_HOURS. */
  stale: boolean;
  /** The latest run was good and under STALE_HOURS ago, whatever the mode was then. */
  fresh: boolean;
};

/**
 * Red after STALE_HOURS without a good run, counted from the last good run or
 * from when the mode was switched, whichever is later, so a sync that never
 * worked turns red too. Never red when off.
 */
export function syncStatusOf(
  season: { autopilot: Mode; autopilotSince: Date },
  rows: { run?: Beat; failed?: Beat },
  now: Date,
): SyncStatus {
  const run = rows.run ?? null;
  const none = !run || run.at < season.autopilotSince;
  const from = none ? season.autopilotSince : run.at;
  const quiet = Math.max(0, (now.getTime() - from.getTime()) / 3_600_000);
  const failed = rows.failed && (!run || rows.failed.at > run.at) ? rows.failed : null;
  return {
    mode: season.autopilot,
    since: season.autopilotSince,
    lastRun: run,
    failed,
    quietHours: Math.floor(quiet),
    none,
    stale: season.autopilot !== "off" && quiet > STALE_HOURS,
    fresh: !!run && !failed && now.getTime() - run.at.getTime() <= STALE_HOURS * 3_600_000,
  };
}

export async function syncStatus(db: Db | Tx, season: { autopilot: Mode; autopilotSince: Date }, now = new Date()): Promise<SyncStatus> {
  const rows = await db.select().from(heartbeat).where(inArray(heartbeat.job, [HEARTBEAT_JOB, FAILED_JOB]));
  const find = (job: string) => rows.find((r) => r.job === job);
  return syncStatusOf(season, { run: find(HEARTBEAT_JOB), failed: find(FAILED_JOB) }, now);
}

const SWITCHED: Record<Mode, string> = { off: "off", shadow: "to shadow", on: "on" };
const hoursText = (h: number) => (h === 0 ? "under an hour" : plural(h, "hour", "hours"));

/** The status in a few words, for the row on More. */
export function syncShort(s: SyncStatus): string {
  if (s.mode === "off") return "Off";
  if (s.stale) return "Stopped. Check it";
  if (s.failed) return "The last run failed";
  return s.none ? "Waiting for its first run" : `Last run ${hoursText(s.quietHours)} ago`;
}

/**
 * One sentence for the Attendance page. Red only when a run that should have
 * happened did not. Null is no season, which has nothing to sync. A good run
 * from before the last switch is not denied: the page still shows it.
 */
export function syncBanner(s: SyncStatus | "unreadable" | null, timezone: string): { text: string; red: boolean } {
  if (s === "unreadable") return { text: "The attendance sync status could not be read.", red: true };
  if (!s || s.mode === "off") return { text: "Attendance sync is off.", red: false };
  if (s.none && s.stale)
    return {
      text: `No attendance sync has worked in the ${hoursText(s.quietHours)} since it was switched ${SWITCHED[s.mode]}. Check the attendance page.`,
      red: true,
    };
  if (s.none && s.lastRun)
    return { text: `Attendance sync was switched ${SWITCHED[s.mode]} ${localTime(s.since, timezone)}. The next run is ${runsAt(timezone)}.`, red: false };
  if (s.none) return { text: `No attendance sync has run yet. It runs once a day, ${runsAt(timezone)}.`, red: false };
  const ago = `${hoursText(s.quietHours)} ago`;
  return s.stale
    ? { text: `Last attendance sync: ${ago}. Check the attendance page.`, red: true }
    : { text: `Last attendance sync: ${ago}.`, red: false };
}

import { and, asc, eq, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db, Tx } from "@/db/client";
import { activity, activityRule, ao, eventAttendance, ledgerEntry, pax, season } from "@/db/schema";
import { applyAttendance, goodDays, LATER, readAttendance, SYNC_DAYS, syncStatus, type Failed, type Role } from "./attendance";
import { evaluateAwardsIn } from "./awards";
import { addDays, lastLoggableDay, localTime, localToday } from "./dates";
import type { F3Api } from "./f3-nation";
import { creditPlanned, entryProblem, freeKey, lockPax, SYNC_ACTOR, voidIn, type PlannedCredit } from "./ledger";
import { outpostLineOf, postLineOf, rulesOn, shortDay } from "./log-lines";
import { Q_SLUG } from "./pax-stats";

// Points from backblasts, for a season whose attendance mode is on. For each
// PAX it compares event_attendance with the ledger, then takes back what lost
// its backblast and adds what is missing. It never touches a row a person made,
// and never gives back a point a person undid.

/** Days a season spends in Shadow before On opens. */
export const SHADOW_DAYS = 7;
/** How many of the days in Shadow need a good run. A missed night or two does not hold On back. */
export const GOOD_DAYS = 5;

type Range = { from: string; to: string };
type Season = typeof season.$inferSelect;
/** What a credit is for: the post (at an AO or an Outpost), or the Q. Each pays once per PAX, AO and day. */
type Part = "post" | "q";
type Line = Pick<typeof activity.$inferSelect, "id" | "slug" | "section" | "kind" | "status" | "aoKind" | "isPost" | "startsOn" | "endsOn" | "noteRequired">;
type Rule = typeof activityRule.$inferSelect;

/** One live event_attendance row. */
export type Seen = {
  paxId: string;
  hidden: boolean;
  eventInstanceId: number;
  aoId: string;
  aoKind: "regular" | "black_ops" | "outpost";
  day: string;
  role: Role;
};
/** One post or Q credit in the ledger, live or undone. */
export type Entry = {
  id: string;
  paxId: string;
  activityId: string;
  part: Part;
  aoId: string | null;
  day: string;
  bySync: boolean;
  eventInstanceId: number | null;
  claimKey: string | null;
  attempt: number;
  undone: { by: string; at: number } | null;
};
type Credit = PlannedCredit & { part: Part };
export type Plan = { voids: string[]; credits: Credit[] };

type Book = { season: Season; post?: Line; outpost?: Line; q?: Line; rules: Rule[] };

const placeOf = (part: Part, at: { aoId: string | null; day: string }) => `${part}|${at.aoId}|${at.day}`;

/**
 * What one PAX's rows call for: credits in `range`, and voids. Pure.
 *
 * Void: the sync's own live credit, inside the last SYNC_DAYS, with no row left
 * for that AO and day. An older one is final.
 *
 * Credit: a row with no live credit for its AO and day, whoever made it. Not
 * when a person was the last to undo one there, and not when the same workout
 * already has a final credit at the AO or day it was moved from.
 *
 * A Q at an Outpost gets the Outpost line only, 3 in total. At a Black Ops AO
 * the Q stays a tap, because a new Black Ops pays on another line.
 */
export function planPax(book: Book, seen: Seen[], entries: Entry[], range: Range, now: Date): Plan {
  const today = localToday(book.season.timezone, now);
  const firstOpen = addDays(today, 1 - SYNC_DAYS);
  const supported = new Set(
    seen.flatMap((r) => [placeOf("post", r), ...(r.role === "pax" ? [] : [placeOf("q", r)])]),
  );
  const isSupported = (e: Entry) => supported.has(placeOf(e.part, e));

  const voids = new Set(
    entries
      .filter((e) => !e.undone && e.bySync && e.day >= firstOpen && !isSupported(e))
      .map((e) => e.id),
  );
  const after = entries.map((e) => (voids.has(e.id) ? { ...e, undone: { by: SYNC_ACTOR, at: Infinity } } : e));
  const live = after.filter((e) => !e.undone);
  const undone = after
    .flatMap((e) => (e.undone ? [{ ...e, undone: e.undone }] : []))
    .sort((a, b) => a.undone.at - b.undone.at || a.attempt - b.attempt);
  const personUndid = (match: (e: Entry) => boolean) => {
    const last = undone.filter(match).at(-1);
    return last !== undefined && last.undone.by !== SYNC_ACTOR;
  };
  const taken = new Set(live.map((e) => placeOf(e.part, e)));
  const finalElsewhere = (part: Part, workout: number) =>
    live.some((e) => e.bySync && e.part === part && e.eventInstanceId === workout && !isSupported(e));
  const keys = new Map<string, (string | null)[]>();
  for (const e of live) keys.set(e.activityId, [...(keys.get(e.activityId) ?? []), e.claimKey]);

  const credits: Credit[] = [];
  const rows = seen
    .filter((r) => !r.hidden && r.day >= range.from && r.day <= range.to)
    .sort((a, b) => a.day.localeCompare(b.day) || a.eventInstanceId - b.eventInstanceId);
  for (const r of rows) {
    const lines: [Part, Line | undefined][] = [["post", r.aoKind === "outpost" ? book.outpost : book.post]];
    if (r.role !== "pax" && r.aoKind === "regular") lines.push(["q", book.q]);
    for (const [part, line] of lines) {
      const place = placeOf(part, r);
      if (!line || taken.has(place) || finalElsewhere(part, r.eventInstanceId)) continue;
      if (entryProblem(line, book.season, { day: r.day, source: "f3nation" }, now)) continue;
      const rule = rulesOn(book.rules, r.day).get(line.id);
      if (!rule) continue;
      const free = freeKey(rule, keys.get(line.id) ?? [], { paxId: r.paxId, activityId: line.id, aoId: r.aoId, day: r.day });
      if (!("key" in free)) continue;
      if (personUndid((e) => e.claimKey === free.key) || personUndid((e) => placeOf(e.part, e) === place)) continue;
      const attempt = undone.filter((e) => e.claimKey === free.key).length;
      credits.push({
        part,
        activityId: line.id,
        ruleId: rule.id,
        aoId: r.aoId,
        day: r.day,
        eventInstanceId: r.eventInstanceId,
        points: rule.points,
        claimKey: free.key,
        // With the AO and day: a workout moved to another AO is a new claim key
        // with no voids yet, and must not repeat the id of the credit it lost.
        requestId: `f3:${r.eventInstanceId}:${r.paxId}:${line.id}:${r.aoId}:${r.day}:${attempt}`,
      });
      taken.add(place);
      keys.set(line.id, [...(keys.get(line.id) ?? []), free.key]);
    }
  }
  return { voids: [...voids], credits };
}

async function loadBook(db: Db | Tx, s: Season): Promise<Book & { parts: Map<string, Part> }> {
  const all = await db.select().from(activity).where(eq(activity.seasonId, s.id)).orderBy(asc(activity.sort), asc(activity.name));
  const rules = await db
    .select({ r: activityRule })
    .from(activityRule)
    .innerJoin(activity, eq(activity.id, activityRule.activityId))
    .where(eq(activity.seasonId, s.id));
  const isQ = (a: Line) => a.slug === Q_SLUG && a.kind === "claim" && a.aoKind === "any_post" && !a.isPost;
  const open = all.filter((a) => a.status === "published" && a.kind === "claim");
  const parts = new Map<string, Part>();
  for (const a of all) {
    if (a.isPost && a.aoKind) parts.set(a.id, "post");
    else if (isQ(a)) parts.set(a.id, "q");
  }
  return { season: s, post: postLineOf(open), outpost: outpostLineOf(open), q: open.find(isQ), rules: rules.map((x) => x.r), parts };
}

/** The plan for everyone, or for one PAX, as the tables stand. Only PAX with something to do are in it. */
async function plans(db: Db | Tx, s: Season, range: Range, now: Date, paxId?: string): Promise<Map<string, Plan>> {
  const { parts, ...book } = await loadBook(db, s);
  const rows = await db
    .select({ r: eventAttendance, aoKind: ao.kind, status: pax.status })
    .from(eventAttendance)
    .innerJoin(ao, eq(ao.id, eventAttendance.aoId))
    .innerJoin(pax, eq(pax.id, eventAttendance.paxId))
    .where(and(isNull(eventAttendance.removedAt), paxId ? eq(eventAttendance.paxId, paxId) : undefined));
  const v = alias(ledgerEntry, "v");
  const credits = await db
    .select({ e: ledgerEntry, by: v.actor, at: v.createdAt })
    .from(ledgerEntry)
    .leftJoin(v, eq(v.voidsId, ledgerEntry.id))
    .where(and(eq(ledgerEntry.seasonId, s.id), eq(ledgerEntry.kind, "credit"), paxId ? eq(ledgerEntry.paxId, paxId) : undefined));

  const byPax = new Map<string, { seen: Seen[]; entries: Entry[] }>();
  const of = (id: string) => {
    const mine = byPax.get(id) ?? { seen: [], entries: [] };
    byPax.set(id, mine);
    return mine;
  };
  for (const { r, aoKind, status } of rows)
    of(r.paxId).seen.push({
      paxId: r.paxId,
      hidden: status === "hidden",
      eventInstanceId: r.eventInstanceId,
      aoId: r.aoId,
      aoKind,
      day: r.eventDate,
      role: r.role,
    });
  for (const { e, by, at } of credits) {
    const part = parts.get(e.activityId!);
    if (!part) continue;
    of(e.paxId).entries.push({
      id: e.id,
      paxId: e.paxId,
      activityId: e.activityId!,
      part,
      aoId: e.aoId,
      day: e.activityDate,
      bySync: e.source === "f3nation" && e.actor === SYNC_ACTOR,
      eventInstanceId: e.eventInstanceId,
      claimKey: e.claimKey,
      attempt: e.attempt,
      undone: by && at ? { by, at: at.getTime() } : null,
    });
  }
  const out = new Map<string, Plan>();
  for (const [id, { seen, entries }] of byPax) {
    const plan = planPax(book, seen, entries, range, now);
    if (plan.voids.length || plan.credits.length) out.set(id, plan);
  }
  return out;
}

export type CreditReport = {
  credited: number;
  voided: number;
  /** PAX with a credit added, by id. For counting across pieces, never shown. */
  pax: string[];
  /** PAX whose credits could not be written. Nothing of theirs changed, and the next run tries again. */
  failed: number;
};

/**
 * Credits posts and Qs from event_attendance for `range`, only while the
 * season's mode is on. One transaction per PAX, under the same lock a tap
 * takes: a tap at the same moment is counted once, one failure leaves the rest
 * credited, and a run that stops halfway is finished by the next one.
 */
export async function creditAttendance(db: Db, seasonId: string, range: Range, now = new Date()): Promise<CreditReport> {
  const out: CreditReport = { credited: 0, voided: 0, pax: [], failed: 0 };
  const [s] = await db.select().from(season).where(eq(season.id, seasonId));
  if (s?.autopilot !== "on") return out;
  for (const paxId of (await plans(db, s, range, now)).keys()) {
    try {
      const done = await creditPax(db, seasonId, paxId, range, now);
      if (!done) break; // switched off while this ran
      out.credited += done.credits.length;
      out.voided += done.voids.length;
      if (done.credits.length) out.pax.push(paxId);
    } catch (e) {
      out.failed++;
      console.error(`Attendance credits for one PAX: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

async function creditPax(db: Db, seasonId: string, paxId: string, range: Range, now: Date): Promise<Plan | null> {
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(season).where(eq(season.id, seasonId)).for("share");
    if (s?.autopilot !== "on") return null;
    await lockPax(tx, paxId);
    // Planned again under the lock: a tap or an undo may have landed since.
    const plan = (await plans(tx, s, range, now, paxId)).get(paxId) ?? { voids: [], credits: [] };
    for (const entryId of plan.voids) {
      const r = await voidIn(tx, { source: "f3nation", actor: SYNC_ACTOR, entryId, requestId: `f3-void:${entryId}`, note: "No longer in the backblast." }, now);
      if (!r.ok) throw new Error(`a void was refused: ${r.reason}`);
    }
    await creditPlanned(tx, seasonId, paxId, plan.credits);
    // Once, after both, so a workout moved within a week leaves its 6 Pack alone.
    if (plan.voids.length || plan.credits.length) await evaluateAwardsIn(tx, paxId, seasonId, now);
    return plan;
  });
}

/** "Credits: 12 added, 1 taken back." for the run's summary. */
export function creditSummary(r: Omit<CreditReport, "pax">): string {
  const failed = r.failed ? ` ${r.failed} PAX could not be credited. The next run tries again.` : "";
  return `Credits: ${r.credited} added, ${r.voided} taken back.${failed}`;
}

// ---------------------------------------------------------------------------
// Credit back: the season so far, in pieces an organizer's browser asks for one
// at a time, so no single request reads the whole season.

/** The season's days up to today in pieces of 14. A tail under a week joins the piece before it, so a piece with no workouts means something is wrong. */
export function creditPieces(s: Pick<Season, "startsOn" | "endsOn">, today: string): Range[] {
  const last = today < s.endsOn ? today : s.endsOn;
  const pieces: Range[] = [];
  for (let from = s.startsOn; from <= last; ) {
    const end = addDays(from, SYNC_DAYS - 1);
    const to = addDays(end, 7) > last ? last : end;
    pieces.push({ from, to });
    from = addDays(to, 1);
  }
  return pieces;
}

export type CreditPreview = {
  ok: true;
  posts: number;
  qs: number;
  points: number;
  /** Credits it would take back, by id. Every piece sees the same ones, so count each once. */
  takenBack: string[];
  pax: string[];
};

class Undo extends Error {}

/**
 * What Credit back would do for `range`. It reads F3 Nation, then works in a
 * transaction it rolls back. Too many removals is the one thing it keeps: they
 * are held, and nothing else was written, so an organizer can accept them.
 */
export async function previewCredits(db: Db, api: F3Api, seasonId: string, range: Range, now = new Date()): Promise<CreditPreview | Failed> {
  const read = await readAttendance(api, range, LATER.action);
  if (!read.ok) return read;
  let result: CreditPreview | Failed = { ok: false, reason: "That season is not here." };
  try {
    await db.transaction(async (tx) => {
      const [s] = await tx.select().from(season).where(eq(season.id, seasonId));
      if (!s) throw new Undo();
      const applied = await applyAttendance(tx, read);
      if (!applied.ok) {
        result = applied;
        return;
      }
      const all = [...(await plans(tx, s, range, now))];
      const credits = all.flatMap(([, p]) => p.credits);
      result = {
        ok: true,
        posts: credits.filter((c) => c.part === "post").length,
        qs: credits.filter((c) => c.part === "q").length,
        points: credits.reduce((n, c) => n + c.points, 0),
        takenBack: all.flatMap(([, p]) => p.voids),
        pax: all.filter(([, p]) => p.credits.length).map(([id]) => id),
      };
      throw new Undo();
    });
  } catch (e) {
    if (!(e instanceof Undo)) throw e;
  }
  return result;
}

/** Reads `range` from F3 Nation, stores it, then credits it. */
export async function creditBack(db: Db, api: F3Api, seasonId: string, range: Range, now = new Date()): Promise<({ ok: true } & CreditReport) | Failed> {
  const read = await readAttendance(api, range, LATER.action);
  if (!read.ok) return read;
  const applied = await db.transaction((tx) => applyAttendance(tx, read));
  return applied.ok ? { ok: true, ...(await creditAttendance(db, seasonId, range, now)) } : applied;
}

// ---------------------------------------------------------------------------
// The switch to On.

const daysOn = (at: Date, days: number) => new Date(at.getTime() + days * 86_400_000);

/** Whether a season stopped now could never be On again: logging closes before SHADOW_DAYS more are up. */
export const stopIsFinal = (s: Season, now = new Date()) =>
  localToday(s.timezone, daysOn(now, SHADOW_DAYS)) > lastLoggableDay(s);

/**
 * Why On cannot be picked yet, or null. The season must have had SHADOW_DAYS in
 * Shadow since it was last switched there, counted from its first day when that
 * is later, with a good run on GOOD_DAYS of them, and its latest run must be
 * good and recent.
 */
export async function onProblem(db: Db | Tx, s: Season, now = new Date()): Promise<string | null> {
  const never = `On cannot open this season: its last day to log, ${shortDay(lastLoggableDay(s))}, comes before ${SHADOW_DAYS} days in Shadow are up.`;
  if (s.autopilot === "off") return stopIsFinal(s, now) ? never : `On opens after ${SHADOW_DAYS} days in Shadow. Pick Shadow first.`;
  if (stopIsFinal(s, s.autopilotSince)) return never;
  const status = await syncStatus(db, s, now);
  const opens = daysOn(s.autopilotSince, SHADOW_DAYS);
  const firstDay = addDays(s.startsOn, SHADOW_DAYS);
  if (localToday(s.timezone, now) < firstDay && localToday(s.timezone, opens) < firstDay)
    return `On opens ${shortDay(firstDay)}, after ${SHADOW_DAYS} days of the season in Shadow.`;
  if (now < opens) return `On opens ${localTime(opens, s.timezone)}, after ${SHADOW_DAYS} days in Shadow.`;
  if (status.none || status.stale || status.failed) return "On needs a good attendance run in the last day. Press Run it now, then try again.";
  const since = localToday(s.timezone, s.autopilotSince);
  const good = await goodDays(db, since > s.startsOn ? since : s.startsOn);
  if (good < GOOD_DAYS) return `On needs a good run on ${GOOD_DAYS} different days in Shadow. So far: ${good}.`;
  return null;
}

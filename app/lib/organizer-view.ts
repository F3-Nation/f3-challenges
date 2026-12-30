import { and, asc, desc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "@/db/client";
import { activity, activityRule, ao, ledgerEntry, pax, paxToken, season, user } from "@/db/schema";
import { newestFirst, notVoided, SYNC_ACTOR } from "./ledger";
import { amountWithUnit, entryName } from "./log-lines";
import { region } from "./region";
import { currentSeason } from "./season";

/** The season organizers work in: the current one, else the latest. */
export async function organizerSeason(db: Db, now = new Date()) {
  const current = await currentSeason(db, now);
  if (current) return current;
  const [latest] = await db.select().from(season).orderBy(desc(season.startsOn)).limit(1);
  return latest;
}

export type RosterRow = {
  id: string;
  name: string;
  status: "pending" | "active" | "hidden";
  points: number;
  /** The newest day they logged, in points or in an amount toward a target, or null. Undone entries do not count. */
  lastDay: string | null;
  /** The day they were added, in the season's time zone. */
  addedOn: string;
  /** A phone has signed in as them at least once. A new link does not undo it. */
  signedIn: boolean;
};

/** Every PAX with their points this season, whatever their status. */
export async function loadRoster(db: Db, s: { id: string; timezone: string } | undefined): Promise<RosterRow[]> {
  const rows = await db
    .select({
      id: pax.id,
      name: pax.name,
      status: pax.status,
      points: sql<number>`coalesce(sum(${ledgerEntry.points}), 0)::int`,
      lastDay: sql<string | null>`max(${ledgerEntry.activityDate}) filter (where ${ledgerEntry.kind} in ('credit', 'progress') and ${notVoided})`,
      addedOn: sql<string>`(${pax.createdAt} at time zone ${s?.timezone ?? region.timezone})::date::text`,
      // A session is revoked, never deleted, so its row stays as the record of a sign-in.
      signedIn: sql<boolean>`exists (select 1 from ${paxToken} t where t.pax_id = ${pax.id} and t.kind = 'session')`,
    })
    .from(pax)
    .leftJoin(ledgerEntry, and(eq(ledgerEntry.paxId, pax.id), eq(ledgerEntry.seasonId, s?.id ?? "")))
    .groupBy(pax.id)
    .orderBy(sql`lower(${pax.name})`);
  return rows;
}

export type PaxHistoryRow = {
  id: string;
  seasonId: string;
  day: string;
  kind: "credit" | "progress" | "adjust" | "void";
  label: string;
  aoId: string | null;
  aoName: string | null;
  points: number;
  note: string | null;
  who: string;
  source: string;
  createdAt: Date;
  /** The void row that cancelled this one, when there is one. */
  voidedBy: string | null;
  canVoid: boolean;
};

/**
 * What a row was, in words: "Correction", "Undo", or the challenge, with the
 * amount for a counter's amount and "target reached" for its award, as on /me.
 */
function rowLabel(
  e: typeof ledgerEntry.$inferSelect,
  activityName: string | null,
  activityKind: string | null,
  unit: string | null,
): string {
  if (e.kind === "adjust") return "Correction";
  if (e.kind === "void") return "Undo";
  const name = entryName(e.kind, activityName, activityKind);
  return e.kind === "progress" ? `${name}, ${amountWithUnit(e.quantity, unit)}` : name;
}

/** Who did it, in words an organizer can read. `actor` is "pax:<id>", "org:<user id>" or "system:<job>". */
export function actorLabel(actor: string, orgName: string | null): string {
  if (actor.startsWith("org:")) return orgName ?? "an organizer";
  if (actor.startsWith("pax:")) return "the PAX";
  return actor === SYNC_ACTOR ? "the backblast sync" : "the system";
}

/** Every row for one PAX in a season, newest first, voids included. */
export async function loadPaxHistory(db: Db, paxId: string, seasonId: string): Promise<PaxHistoryRow[]> {
  const v = alias(ledgerEntry, "v");
  const rows = await db
    .select({
      e: ledgerEntry,
      activityName: activity.name,
      activityKind: activity.kind,
      unit: activity.unit,
      aoName: ao.name,
      orgName: user.name,
      voidRow: v.id,
    })
    .from(ledgerEntry)
    .leftJoin(activity, eq(activity.id, ledgerEntry.activityId))
    .leftJoin(ao, eq(ao.id, ledgerEntry.aoId))
    .leftJoin(user, sql`'org:' || ${user.id} = ${ledgerEntry.actor}`)
    .leftJoin(v, eq(v.voidsId, ledgerEntry.id))
    .where(and(eq(ledgerEntry.paxId, paxId), eq(ledgerEntry.seasonId, seasonId)))
    .orderBy(desc(ledgerEntry.activityDate), ...newestFirst);
  return rows.map(({ e, activityName, activityKind, unit, aoName, orgName, voidRow }) => ({
    id: e.id,
    seasonId: e.seasonId,
    day: e.activityDate,
    kind: e.kind,
    label: rowLabel(e, activityName, activityKind, unit),
    aoId: e.aoId,
    aoName,
    points: e.points,
    note: e.note,
    who: actorLabel(e.actor, orgName),
    source: e.source,
    createdAt: e.createdAt,
    voidedBy: voidRow,
    canVoid: e.kind !== "void" && !voidRow,
  }));
}

export type LoggableActivity = {
  id: string;
  name: string;
  noteRequired: boolean;
  aoKind: "any_post" | "outpost" | null;
  /** What a counter is counted in. Null for a one-tap line. */
  unit: string | null;
};

/** Published lines an organizer can log for a PAX, awards and counters included. */
export async function loadLoggable(db: Db, seasonId: string): Promise<LoggableActivity[]> {
  const rows = await db
    .select({ a: activity })
    .from(activity)
    .where(
      and(
        eq(activity.seasonId, seasonId),
        eq(activity.status, "published"),
        sql`exists (select 1 from ${activityRule} r where r.activity_id = ${activity.id})`,
      ),
    )
    .orderBy(asc(activity.sort), asc(activity.name));
  return rows.map(({ a }) => ({
    id: a.id,
    name: a.name,
    noteRequired: a.noteRequired,
    aoKind: a.aoKind,
    unit: a.kind === "counter" ? a.unit : null,
  }));
}

export type ActivityRow = {
  id: string;
  createdAt: Date;
  paxName: string;
  day: string;
  label: string;
  aoName: string | null;
  points: number;
  note: string | null;
  who: string;
  isVoid: boolean;
};

/** The latest ledger rows across every PAX. */
export async function loadLatestRows(db: Db, limit = 200): Promise<ActivityRow[]> {
  const rows = await db
    .select({
      e: ledgerEntry,
      paxName: pax.name,
      activityName: activity.name,
      activityKind: activity.kind,
      unit: activity.unit,
      aoName: ao.name,
      orgName: user.name,
    })
    .from(ledgerEntry)
    .innerJoin(pax, eq(pax.id, ledgerEntry.paxId))
    .leftJoin(activity, eq(activity.id, ledgerEntry.activityId))
    .leftJoin(ao, eq(ao.id, ledgerEntry.aoId))
    .leftJoin(user, sql`'org:' || ${user.id} = ${ledgerEntry.actor}`)
    .orderBy(...newestFirst)
    .limit(limit);
  return rows.map(({ e, paxName, activityName, activityKind, unit, aoName, orgName }) => ({
    id: e.id,
    createdAt: e.createdAt,
    paxName,
    day: e.activityDate,
    label: rowLabel(e, activityName, activityKind, unit),
    aoName,
    points: e.points,
    note: e.note,
    who: actorLabel(e.actor, orgName),
    isVoid: e.kind === "void",
  }));
}

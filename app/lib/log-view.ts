import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "@/db/client";
import { activity, activityRule, ao, ledgerEntry, type Tier } from "@/db/schema";
import { CENTRAL, editableWindow, lastLoggableDay, localToday, seasonPhase, type SeasonPhase } from "./dates";
import { newestFirst, notVoided, totals } from "./ledger";
import { wingFill } from "./path";
import { awardTakenBy } from "./progress";
import {
  amountWithUnit,
  dayChoices,
  longDay,
  type AoChoice,
  type DayChoice,
  type LineRule,
  type LiveCredit,
  type LogLine,
} from "./log-lines";
import { currentSeason, latestStartedSeason } from "./season";

/**
 * Today in the current season's time zone: the date a log or undo page is drawn
 * for, and the date the server holds it to when it comes back.
 */
export async function seasonToday(db: Db, now = new Date()): Promise<string> {
  const s = await currentSeason(db, now);
  return localToday(s?.timezone ?? CENTRAL, now);
}

/** The rail's crest, for a page that shows no total of its own. Null with no season. */
export async function loadWing(db: Db, paxId: string, now = new Date()) {
  const s = (await currentSeason(db, now)) ?? (await latestStartedSeason(db, now));
  if (!s) return null;
  const mine = await totals(db, s.id, [paxId]);
  return wingFill(mine.at(0)?.points ?? 0, s.tiers);
}

export type LogView = {
  /** The date this view was built for, in the season's time zone. */
  today: string;
  timezone: string;
} & (
  | {
      state: "closed";
      message: string;
      /** True before the season opens, so the page can say to come back then. */
      upcoming: boolean;
    }
  | {
      state: "open";
      seasonId: string;
      seasonName: string;
      /** The season's last day that counts. */
      endsOn: string;
      phase: SeasonPhase;
      /** The last day a PAX may log: the season's end plus its grace days. */
      lastDay: string;
      total: number;
      tiers: Tier[];
      lines: LogLine[];
      aos: AoChoice[];
      /** The AOs of the PAX's live credits, newest first, no repeats, never an Outpost. */
      recentAoIds: string[];
      days: DayChoice[];
      live: LiveCredit[];
    }
);

/** What the log screen needs for one PAX, read in a few queries. */
export async function loadLogView(db: Db, paxId: string, now = new Date()): Promise<LogView> {
  // An upcoming season wins, so a successor loaded early still says "Opens <date>".
  // With none, the newest finished season says it has ended.
  const s = (await currentSeason(db, now)) ?? (await latestStartedSeason(db, now));
  if (!s)
    return {
      state: "closed",
      message: "No challenge is open right now.",
      upcoming: false,
      today: localToday(CENTRAL, now),
      timezone: CENTRAL,
    };
  const today = localToday(s.timezone, now);
  const window = editableWindow(s, today);
  if (window.from > window.to) {
    const upcoming = today < s.startsOn;
    return {
      state: "closed",
      today,
      timezone: s.timezone,
      upcoming,
      message: upcoming
        ? `Opens ${longDay(s.startsOn)}`
        : `This challenge has ended. The last day to log was ${longDay(lastLoggableDay(s))}.`,
    };
  }

  const [activities, rules, aoRows, credits, mine, amounts, taken] = await Promise.all([
    db
      .select()
      .from(activity)
      .where(and(eq(activity.seasonId, s.id), eq(activity.status, "published")))
      .orderBy(asc(activity.sort), asc(activity.name)),
    db
      .select({ r: activityRule })
      .from(activityRule)
      .innerJoin(activity, eq(activity.id, activityRule.activityId))
      .where(eq(activity.seasonId, s.id)),
    db.select().from(ao).where(eq(ao.active, true)).orderBy(asc(ao.name)),
    db
      .select({
        id: ledgerEntry.id,
        source: ledgerEntry.source,
        points: ledgerEntry.points,
        activityId: ledgerEntry.activityId,
        aoId: ledgerEntry.aoId,
        day: ledgerEntry.activityDate,
        aoKind: ao.kind,
        isPost: activity.isPost,
        createdAt: ledgerEntry.createdAt,
      })
      .from(ledgerEntry)
      .innerJoin(activity, eq(activity.id, ledgerEntry.activityId))
      .leftJoin(ao, eq(ao.id, ledgerEntry.aoId))
      .where(
        and(
          eq(ledgerEntry.paxId, paxId),
          eq(ledgerEntry.seasonId, s.id),
          eq(ledgerEntry.kind, "credit"),
          notVoided,
        ),
      )
      .orderBy(desc(ledgerEntry.activityDate), desc(ledgerEntry.createdAt)),
    totals(db, s.id, [paxId]),
    // How much this PAX has added to each counter. Postgres adds, so decimals stay exact.
    db
      .select({ activityId: ledgerEntry.activityId, sum: sql<string>`sum(${ledgerEntry.quantity})::text` })
      .from(ledgerEntry)
      .where(
        and(
          eq(ledgerEntry.paxId, paxId),
          eq(ledgerEntry.seasonId, s.id),
          eq(ledgerEntry.kind, "progress"),
          notVoided,
        ),
      )
      .groupBy(ledgerEntry.activityId),
    // Counters whose award an organizer took away from this PAX.
    db
      .selectDistinct({ activityId: ledgerEntry.activityId })
      .from(ledgerEntry)
      .where(and(awardTakenBy(paxId), eq(ledgerEntry.seasonId, s.id))),
  ]);
  const soFar = new Map(amounts.map((r) => [r.activityId, Number(r.sum)]));
  const removed = new Set(taken.map((r) => r.activityId));

  // Every version of each line's rule up to the newest day a PAX may pick. The
  // form reads the one in force on the picked day with `lineOn`; one date must
  // not decide the whole season. A price that starts later is not sent, so no
  // row shows it before it is in force.
  const rulesOf = new Map<string, LineRule[]>();
  for (const { r } of rules) {
    if (r.effectiveFrom > window.to) continue;
    const list = rulesOf.get(r.activityId) ?? [];
    list.push({
      activityId: r.activityId,
      effectiveFrom: r.effectiveFrom,
      version: r.version,
      points: r.points,
      capCount: r.capCount,
      capPeriod: r.capPeriod,
      perAo: r.perAo,
      seasonCap: r.seasonCap,
      target: r.target,
    });
    rulesOf.set(r.activityId, list);
  }

  const lines: LogLine[] = [];
  for (const a of activities) {
    const own = rulesOf.get(a.id) ?? [];
    const from = a.startsOn ?? s.startsOn;
    const to = a.endsOn ?? s.endsOn;
    // Lines whose dates ended are still returned: a day inside them can still be picked.
    if (own.length === 0 || from > window.to) continue;
    lines.push({
      id: a.id,
      slug: a.slug,
      name: a.name,
      hint: a.hint,
      section: a.section,
      kind: a.kind,
      aoKind: a.aoKind,
      noteRequired: a.noteRequired,
      isPost: a.isPost,
      from,
      to,
      unit: a.unit,
      soFar: soFar.get(a.id) ?? 0,
      awardRemoved: a.kind === "counter" && removed.has(a.id),
      rules: own,
    });
  }
  // Core lines first, each group in the order the organizers set.
  lines.sort((x, y) => Number(y.section === "core") - Number(x.section === "core"));

  const live = credits.flatMap((c) =>
    c.activityId
      ? [{ id: c.id, activityId: c.activityId, aoId: c.aoId, day: c.day, isPost: c.isPost, source: c.source, points: c.points }]
      : [],
  );
  const recentAoIds = [
    ...new Set(credits.flatMap((c) => (c.aoId && c.aoKind && c.aoKind !== "outpost" ? [c.aoId] : []))),
  ];

  return {
    state: "open",
    seasonId: s.id,
    seasonName: s.name,
    endsOn: s.endsOn,
    phase: seasonPhase(s, today),
    lastDay: lastLoggableDay(s),
    today,
    timezone: s.timezone,
    total: mine.at(0)?.points ?? 0,
    tiers: s.tiers,
    lines,
    aos: aoRows.map((a) => ({ id: a.id, name: a.name, kind: a.kind, meetsOn: a.meetsOn })),
    recentAoIds,
    days: dayChoices(window.from, window.to, today),
    live,
  };
}

export type HistoryRow = {
  id: string;
  day: string;
  kind: "credit" | "adjust" | "progress";
  source: LiveCredit["source"];
  name: string;
  isPost: boolean;
  slug: string | null;
  aoName: string | null;
  points: number;
  /** For a counter's amount, "12 miles". Null for the rest. */
  amount: string | null;
  note: string | null;
  /** Who undid it, when it has been undone. */
  voidedBy: "you" | "an organizer" | "the system" | null;
  canUndo: boolean;
};

export type History = {
  /** The date this history was built for, in the season's time zone. */
  today: string;
  timezone: string;
  seasonId: string;
  /** The season's first day, last day that counts, and the days after it that still log. */
  startsOn: string;
  endsOn: string;
  graceDays: number;
  seasonName: string;
  total: number;
  tiers: Tier[];
  rows: HistoryRow[];
};

/**
 * One PAX's own rows for the current season, newest day first.
 * Holds notes and undone rows. Never use it for another PAX: see app/lib/pax-view.ts.
 */
export async function loadHistory(db: Db, paxId: string, now = new Date()): Promise<History | null> {
  const s = await currentSeason(db, now);
  if (!s) return null;
  const today = localToday(s.timezone, now);
  const window = editableWindow(s, today);
  const v = alias(ledgerEntry, "v");

  const [rows, mine] = await Promise.all([
    db
      .select({
        e: ledgerEntry,
        activityName: activity.name,
        activityKind: activity.kind,
        slug: activity.slug,
        isPost: activity.isPost,
        unit: activity.unit,
        aoName: ao.name,
        voidSource: v.source,
      })
      .from(ledgerEntry)
      .leftJoin(activity, eq(activity.id, ledgerEntry.activityId))
      .leftJoin(ao, eq(ao.id, ledgerEntry.aoId))
      .leftJoin(v, eq(v.voidsId, ledgerEntry.id))
      .where(
        and(
          eq(ledgerEntry.paxId, paxId),
          eq(ledgerEntry.seasonId, s.id),
          inArray(ledgerEntry.kind, ["credit", "adjust", "progress"]),
        ),
      )
      .orderBy(desc(ledgerEntry.activityDate), ...newestFirst),
    totals(db, s.id, [paxId]),
  ]);

  return {
    today,
    timezone: s.timezone,
    seasonId: s.id,
    startsOn: s.startsOn,
    endsOn: s.endsOn,
    graceDays: s.graceDays,
    seasonName: s.name,
    total: mine.at(0)?.points ?? 0,
    tiers: s.tiers,
    rows: rows.map(({ e, activityName, activityKind, slug, isPost, unit, aoName, voidSource }) => {
      // The where clause leaves these out. Here so the compiler checks the kinds that are left.
      if (e.kind === "void") throw new Error("A void row reached history");
      const voidedBy = !voidSource
        ? null
        : voidSource === "pax"
          ? "you"
          : voidSource === "organizer"
            ? "an organizer"
            : "the system";
      return {
        id: e.id,
        day: e.activityDate,
        kind: e.kind,
        source: e.source,
        isPost: isPost ?? false,
        slug,
        name:
          e.kind === "adjust"
            ? "Correction by an organizer"
            : activityKind === "counter" && e.kind === "credit"
              ? `${activityName}, target reached`
              : (activityName ?? "Entry"),
        aoName,
        points: e.points,
        amount: e.kind === "progress" ? amountWithUnit(e.quantity, unit) : null,
        note: e.note,
        voidedBy,
        canUndo:
          (e.kind === "credit" || e.kind === "progress") &&
          e.source === "pax" &&
          !voidedBy &&
          e.activityDate >= window.from,
      };
    }),
  };
}

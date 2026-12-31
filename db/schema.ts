import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { Award } from "../app/lib/region-schema";

const at = () => timestamp({ withTimezone: true });

export type Tier = { name: string; points: number };

export const season = pgTable(
  "season",
  {
    id: text().primaryKey(), // "2027", or "pilot"
    name: text().notNull(),
    startsOn: date().notNull(),
    endsOn: date().notNull(),
    timezone: text().notNull().default("America/Chicago"),
    // Legacy since migration 0007: nothing reads it. grace_days replaced it.
    backfillDays: integer().notNull().default(7),
    // Days after endsOn that PAX can still log this season. 6 makes 4.6 the
    // last day for a season that ends 3.31, and 4.7 the final board.
    graceDays: integer().notNull().default(6),
    tiers: jsonb().$type<Tier[]>().notNull(),
    isPublic: boolean().notNull().default(true), // the pilot season is false
    // The F3 Nation attendance sync. off: it does nothing. shadow: it records
    // who was at each workout and never touches the ledger. on: it also credits
    // posts and Qs from those rows.
    autopilot: text({ enum: ["off", "shadow", "on"] })
      .notNull()
      .default("off"),
    // When the mode last changed. The sync notice counts a missing run
    // from here when no run has worked since.
    autopilotSince: at().notNull().defaultNow(),
  },
  (t) => [
    check("season_autopilot_ck", sql`${t.autopilot} in ('off','shadow','on')`),
    check("season_grace_ck", sql`${t.graceDays} >= 0`),
  ],
);

export const pax = pgTable(
  "pax",
  {
    id: text().primaryKey(),
    name: text().notNull(), // F3 name only, never a legal name
    status: text({ enum: ["pending", "active", "hidden"] })
      .notNull()
      .default("active"),
    f3UserId: integer().unique(),
    f3LinkOff: boolean().notNull().default(false), // an organizer unlinked them, so the nightly run leaves them alone
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("pax_name_unq").on(sql`lower(${t.name})`),
    check("pax_status_ck", sql`${t.status} in ('pending','active','hidden')`),
  ],
);

/** Who a PAX tracks on Board. Private to them. Not ledger data, so a row may be deleted. */
export const paxPin = pgTable(
  "pax_pin",
  {
    paxId: text()
      .notNull()
      .references(() => pax.id),
    pinnedPaxId: text()
      .notNull()
      .references(() => pax.id),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.paxId, t.pinnedPaxId] }),
    check("pax_pin_self_ck", sql`${t.paxId} <> ${t.pinnedPaxId}`),
  ],
);

// Links, installed-app codes and signed-in phones are all hashed secrets that
// belong to one PAX, so they share a table. Revoking a PAX revokes all three.
export const paxToken = pgTable(
  "pax_token",
  {
    id: text().primaryKey(),
    paxId: text()
      .notNull()
      .references(() => pax.id),
    kind: text({ enum: ["link", "code", "session"] }).notNull(),
    tokenHash: text().notNull().unique(), // sha256 hex, the raw value is never stored
    createdBy: text().notNull(),
    createdAt: at().notNull().defaultNow(),
    expiresAt: at(),
    usedAt: at(),
    revokedAt: at(),
  },
  (t) => [
    index("pax_token_pax_idx").on(t.paxId),
    check("pax_token_kind_ck", sql`${t.kind} in ('link','code','session')`),
  ],
);

export const ao = pgTable(
  "ao",
  {
    id: text().primaryKey(),
    name: text().notNull().unique(),
    kind: text({ enum: ["regular", "black_ops", "outpost"] })
      .notNull()
      .default("regular"),
    f3OrgId: integer().unique(),
    inGauntlet: boolean().notNull().default(false),
    active: boolean().notNull().default(true),
    // Weekdays this AO meets, 0 = Sunday. Null means not set yet, offered every
    // day; an organizer's "any day" is all seven. Only the log page's pickers
    // read it: it never changes a point, a Gauntlet list or a sync credit.
    meetsOn: integer().array(),
  },
  (t) => [
    // Names are unique in any letter case, so one AO cannot be listed twice and
    // give a PAX two post credits on one day.
    uniqueIndex("ao_name_unq").on(sql`lower(${t.name})`),
    check("ao_kind_ck", sql`${t.kind} in ('regular','black_ops','outpost')`),
    check(
      "ao_meets_on_ck",
      sql`${t.meetsOn} is null or (cardinality(${t.meetsOn}) between 1 and 7 and ${t.meetsOn} <@ array[0,1,2,3,4,5,6])`,
    ),
  ],
);

export const activity = pgTable(
  "activity",
  {
    id: text().primaryKey(), // "<season>-<slug>", for example "2027-post"
    seasonId: text()
      .notNull()
      .references(() => season.id),
    slug: text().notNull(),
    name: text().notNull(),
    hint: text().notNull().default(""), // the written rule, shown beside the button
    section: text({ enum: ["core", "special"] }).notNull(),
    // claim: one tap, PAX logs it. counter: adds up to a target.
    // award: organizers or the evaluator grant it, PAX cannot tap it.
    kind: text({ enum: ["claim", "counter", "award"] }).notNull(),
    status: text({ enum: ["draft", "published", "retired"] })
      .notNull()
      .default("draft"),
    aoKind: text({ enum: ["any_post", "outpost"] }), // null means no AO is asked for
    isPost: boolean().notNull().default(false), // counts toward 6 Pack days
    noteRequired: boolean().notNull().default(false),
    unit: text(), // "miles", "merkins": set for a counter, null for the rest
    startsOn: date(), // null means the season's own dates
    endsOn: date(),
    // The season file's award object. null: not an award, or one given by hand only.
    award: jsonb().$type<Award>(),
    // On a one-tap line paid once a season: how many pounds a PAX loses to be
    // paid without tapping. null: no weight tracking. See app/lib/weight.ts.
    weightLoss: integer(),
    // On a counter: the most of one day that counts toward the target. null: no limit.
    dailyLimit: numeric({ mode: "number" }),
    sort: integer().notNull().default(0),
    // The organizer's press that made it, so a repeated press returns this one.
    requestId: text().unique("activity_request_unq"),
    updatedBy: text().notNull(),
    updatedAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("activity_slug_unq").on(t.seasonId, t.slug),
    // Names are unique in any letter case within a season, so two saves at the
    // same moment cannot make twins that PAX cannot tell apart.
    uniqueIndex("activity_name_unq").on(t.seasonId, sql`lower(${t.name})`),
    check("activity_kind_ck", sql`${t.kind} in ('claim','counter','award')`),
    check(
      "activity_status_ck",
      sql`${t.status} in ('draft','published','retired')`,
    ),
    check(
      "activity_unit_ck",
      sql`(${t.kind} = 'counter') = (${t.unit} is not null)`,
    ),
    check(
      "activity_weight_loss_ck",
      sql`${t.weightLoss} is null or (${t.kind} = 'claim' and ${t.weightLoss} between 1 and 100)`,
    ),
    check("activity_daily_limit_ck", sql`${t.dailyLimit} is null or (${t.kind} = 'counter' and ${t.dailyLimit} > 0)`),
  ],
);

// Insert-only. A price or cap change is a new version. An activity with no
// version is unpriced and cannot be published.
export const activityRule = pgTable(
  "activity_rule",
  {
    id: text().primaryKey(),
    activityId: text()
      .notNull()
      .references(() => activity.id),
    version: integer().notNull(),
    points: integer().notNull(),
    capCount: integer().notNull().default(1),
    capPeriod: text({ enum: ["day", "week", "month", "season"] }).notNull(),
    perAo: boolean().notNull().default(false),
    seasonCap: integer(),
    target: numeric({ mode: "number" }), // counters only, see activity_rule_target
    effectiveFrom: date().notNull(),
    createdBy: text().notNull(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("activity_rule_version_unq").on(t.activityId, t.version),
    check("rule_points_ck", sql`${t.points} between 0 and 100`),
    check("rule_target_ck", sql`${t.target} > 0`), // passes when there is no target
    check("rule_cap_ck", sql`${t.capCount} between 1 and 20`),
    check(
      "rule_period_ck",
      sql`${t.capPeriod} in ('day','week','month','season')`,
    ),
  ],
);

// Append-only, enforced by triggers in the ledger_guards migration.
// credit: points for an activity. progress: counter amount, always 0 points.
// adjust: organizer correction with a reason. void: cancels one earlier row.
export const ledgerEntry = pgTable(
  "ledger_entry",
  {
    id: text().primaryKey(),
    seasonId: text()
      .notNull()
      .references(() => season.id),
    paxId: text()
      .notNull()
      .references(() => pax.id),
    activityId: text().references(() => activity.id), // null only for adjust
    ruleId: text().references(() => activityRule.id),
    aoId: text().references(() => ao.id),
    kind: text({ enum: ["credit", "progress", "adjust", "void"] }).notNull(),
    source: text({
      enum: ["pax", "organizer", "f3nation", "form", "evaluator"],
    }).notNull(),
    activityDate: date().notNull(), // the day it happened, America/Chicago
    quantity: numeric({ mode: "number" }).notNull().default(1),
    points: integer().notNull(), // copied from the rule when the row is written
    claimKey: text(), // what this credit uses up, see app/lib/claim-key.ts
    attempt: integer().notNull().default(0), // set by trigger: voids so far on this key
    voidsId: text().references((): AnyPgColumn => ledgerEntry.id),
    eventInstanceId: integer(), // F3 Nation workout, sync rows only
    // A Gauntlet or Modified Gauntlet the evaluator paid: the Gauntlet AOs it
    // was judged against. Its takeback checks these only, so a later list
    // change never takes it back.
    gauntletAos: text().array(),
    note: text(),
    actor: text().notNull(), // "pax:<id>", "org:<user id>" or "system:<job>"
    requestId: text().notNull().unique(), // one per tap, makes a double tap harmless
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ledger_claim_unq")
      .on(t.claimKey, t.attempt)
      .where(sql`${t.kind} = 'credit'`),
    uniqueIndex("ledger_void_unq").on(t.voidsId),
    index("ledger_pax_idx").on(t.seasonId, t.paxId, t.activityDate),
    check(
      "ledger_kind_ck",
      sql`${t.kind} in ('credit','progress','adjust','void')`,
    ),
    check(
      "ledger_credit_ck",
      sql`${t.kind} <> 'credit' or (${t.claimKey} is not null and ${t.ruleId} is not null and ${t.activityId} is not null)`,
    ),
    check(
      "ledger_progress_ck",
      sql`${t.kind} <> 'progress' or (${t.points} = 0 and ${t.activityId} is not null)`,
    ),
    check(
      "ledger_adjust_ck",
      sql`${t.kind} <> 'adjust' or length(coalesce(${t.note}, '')) > 0`,
    ),
    check(
      "ledger_void_ck",
      sql`(${t.kind} = 'void') = (${t.voidsId} is not null)`,
    ),
  ],
);

// A PAX's weights for a line that tracks them: one starting weight, then at most
// one a day. Only that PAX may ever see one, so nothing but app/lib/weight.ts
// reads them (tests/weight.test.ts checks). Not ledger data: a row may be changed or deleted.
export const weighIn = pgTable(
  "weigh_in",
  {
    id: text().primaryKey(),
    activityId: text()
      .notNull()
      .references(() => activity.id),
    paxId: text()
      .notNull()
      .references(() => pax.id),
    isStart: boolean().notNull(),
    day: date().notNull(), // for the starting weight, the day it was first saved
    pounds: numeric({ mode: "number", precision: 4, scale: 1 }).notNull(),
  },
  (t) => [
    uniqueIndex("weigh_in_start_unq").on(t.activityId, t.paxId).where(sql`${t.isStart}`),
    uniqueIndex("weigh_in_day_unq").on(t.activityId, t.paxId, t.day).where(sql`not ${t.isStart}`),
    check("weigh_in_pounds_ck", sql`${t.pounds} between 80 and 700`),
  ],
);

// Each season month's Gauntlet list, written once the list locks at the end
// of the month's 1st (Central), or of the season's first day when that is
// later. AO ids only. A trigger refuses any change, so a later edit to the AO
// page never changes a past month.
export const gauntletMonth = pgTable(
  "gauntlet_month",
  {
    seasonId: text()
      .notNull()
      .references(() => season.id),
    month: text().notNull(), // "2027-01"
    aoIds: text().array().notNull(),
    lockedAt: at().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.seasonId, t.month] }),
    check("gauntlet_month_month_ck", sql`${t.month} ~ '^[0-9]{4}-[0-9]{2}$'`),
  ],
);

// Better Auth, organizers only. A row in "user" is the allowlist: sign-up is
// off, so an email that is not here never gets a code.
export const user = pgTable("user", {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: boolean().notNull().default(false),
  image: text(),
  createdAt: at().notNull().defaultNow(),
  updatedAt: at().notNull().defaultNow(),
});

export const session = pgTable("session", {
  id: text().primaryKey(),
  expiresAt: at().notNull(),
  token: text().notNull().unique(),
  createdAt: at().notNull().defaultNow(),
  updatedAt: at().notNull().defaultNow(),
  ipAddress: text(),
  userAgent: text(),
  userId: text()
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});

export const account = pgTable("account", {
  id: text().primaryKey(),
  accountId: text().notNull(),
  providerId: text().notNull(),
  userId: text()
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text(),
  refreshToken: text(),
  idToken: text(),
  accessTokenExpiresAt: at(),
  refreshTokenExpiresAt: at(),
  scope: text(),
  password: text(),
  createdAt: at().notNull().defaultNow(),
  updatedAt: at().notNull().defaultNow(),
});

export const verification = pgTable("verification", {
  id: text().primaryKey(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: at().notNull(),
  createdAt: at().notNull().defaultNow(),
  updatedAt: at().notNull().defaultNow(),
});

/** An organizer's passkeys, for signing in without an emailed code. Holds public keys only. */
export const passkey = pgTable(
  "passkey",
  {
    id: text().primaryKey(),
    name: text(),
    publicKey: text().notNull(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    credentialID: text().notNull().unique(),
    counter: integer().notNull(),
    deviceType: text().notNull(),
    backedUp: boolean().notNull(),
    transports: text(),
    createdAt: at(),
    aaguid: text(),
  },
  (t) => [index("passkey_user_idx").on(t.userId)],
);

export const rateLimit = pgTable("rate_limit", {
  id: text().primaryKey(),
  key: text().notNull().unique(),
  count: integer().notNull(),
  lastRequest: bigint({ mode: "number" }).notNull(),
});

// Jobs outside the app report here. The backup job says it is done, and the
// organizer banner and /api/health read the time.
export const heartbeat = pgTable("heartbeat", {
  job: text().primaryKey(),
  at: at().notNull().defaultNow(),
  detail: text(),
});

// Who F3 Nation's backblasts say was at each workout, for linked PAX only. The
// daily sync (app/lib/attendance.ts) keeps it. A backblast edit deletes and
// reinserts F3's own rows, so a row is keyed on the workout and the PAX, never
// on F3's attendance id. Nothing here moves points: app/lib/attendance-credit.ts reads it to credit.
export const eventAttendance = pgTable(
  "event_attendance",
  {
    eventInstanceId: integer().notNull(),
    paxId: text()
      .notNull()
      .references(() => pax.id),
    aoId: text()
      .notNull()
      .references(() => ao.id),
    eventDate: date().notNull(),
    role: text({ enum: ["pax", "q", "co_q"] }).notNull(),
    firstSeenAt: at().notNull().defaultNow(),
    lastSeenAt: at().notNull().defaultNow(),
    removedAt: at(), // set when the row or its workout is gone from F3 Nation
  },
  (t) => [
    primaryKey({ columns: [t.eventInstanceId, t.paxId, t.role] }),
    index("event_attendance_date_idx").on(t.eventDate),
    check("event_attendance_role_ck", sql`${t.role} in ('pax','q','co_q')`),
  ],
);

export type HeldWorkout = { aoName: string; day: string; rows: number };

// Removals the sync refused because there were more than it removes in one
// run (app/lib/attendance.ts), by a hash of the set's keys. The nightly run and
// each piece of Credit back can have one. An organizer who checks the workouts
// accepts it once, and the next run over those days that finds exactly that set
// removes it and deletes this row.
// It names workouts by AO and day, never a PAX.
export const attendanceHold = pgTable("attendance_hold", {
  fingerprint: text().primaryKey(),
  rows: integer().notNull(),
  workouts: jsonb().$type<HeldWorkout[]>().notNull(),
  heldAt: at().notNull().defaultNow(),
  acceptedAt: at(),
  acceptedBy: text(),
});

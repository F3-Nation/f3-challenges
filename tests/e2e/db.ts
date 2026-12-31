import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

// Fake-only databases for the browser tests. playwright.config.ts names the run,
// so no two runs share one (tests/helpers/run-database.ts).
const RUN = process.env.E2E_RUN;
export const MAIN = `${RUN}_e2e`;
export const OPENS = `${RUN}_e2e_opens`;
/** For the attendance page with a fake F3 Nation API and key. Its own sign-in limits. */
export const F3 = `${RUN}_e2e_f3`;
/** The scorecard every browser test runs on. */
export const SEASON_FILE = "tests/fixtures/season.json";
/** For the 6 Pack and Gauntlet progress and Me's history, with their own fake PAX. */
export const AWARDS = `${RUN}_e2e_awards`;
/** Missing at first, so every page fails, then made, so they work again. */
export const DOWN = `${RUN}_e2e_down`;

const HOST = "postgresql://postgres:postgres@localhost:5432";
export const dbUrl = (name: string) => `${HOST}/${name}`;

// Etc/GMT+12 is UTC-12 and Etc/GMT-12 is UTC+12. Both are always on the same
// clock time, a day apart, so moving a season from BEHIND to AHEAD turns its
// date by exactly one day, at any hour the tests run.
export const DAY = 24 * 60 * 60 * 1000;
export const BEHIND = "Etc/GMT+12";
export const AHEAD = "Etc/GMT-12";

async function onServer(sql: string) {
  const admin = new Client({ connectionString: dbUrl("postgres") });
  await admin.connect();
  try {
    await admin.query(sql);
  } finally {
    await admin.end();
  }
}

/** Drops a fake database, closing anything still connected to it. */
export const drop = (name: string) => onServer(`drop database if exists "${name}" with (force)`);

/** Drops a fake database and makes it again, empty apart from the migrations. */
export async function rebuild(name: string) {
  await drop(name);
  await onServer(`create database "${name}"`);
  const client = new Client({ connectionString: dbUrl(name) });
  await client.connect();
  try {
    await migrate(drizzle({ client }), { migrationsFolder: "db/migrations" });
  } finally {
    await client.end();
  }
}

async function query<T>(name: string, sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: dbUrl(name) });
  await client.connect();
  try {
    return (await client.query(sql, params)).rows as T[];
  } finally {
    await client.end();
  }
}

/** Moves every season in the database to another time zone. */
export async function setZone(name: string, zone: string) {
  await query(name, "update season set timezone = $1", [zone]);
}

/**
 * Four PAX for the organizer's lists: two quiet ones, whose names sort the other
 * way round from their days, one waiting and one hidden. Run again, it starts over.
 */
export async function plantLists(name: string) {
  await clearLists(name);
  await query(
    name,
    `insert into pax (id, name, status, created_at) values
       ('fake-list-1', 'Fake Quiet Abel', 'active', now() - interval '11 days'),
       ('fake-list-2', 'Fake Quiet Zeke', 'active', now() - interval '12 days'),
       ('fake-list-3', 'Fake Waiting', 'pending', now()),
       ('fake-list-4', 'Fake Hidden', 'hidden', now())`,
  );
  await query(
    name,
    `insert into pax_token (id, pax_id, kind, token_hash, created_by)
     select id || '-session', id, 'session', id || '-session', 'test' from pax where id in ('fake-list-1', 'fake-list-2')`,
  );
}

export async function clearLists(name: string) {
  await query(name, "delete from pax_token where pax_id like 'fake-list-%'");
  await query(name, "delete from pax where id like 'fake-list-%'");
}

// These helpers skip rows the award evaluator writes: on a day that completes the
// week's 6 Pack, a post and its undo each add an award row right after their own.

/** Rows in the ledger for the fake PAX the tests sign in as, awards left out. */
export async function ledgerRows(name: string): Promise<number> {
  const [row] = await query<{ n: string }>(name, "select count(*) as n from ledger_entry where pax_id = 'fake-pax-1' and source <> 'evaluator'");
  return Number(row.n);
}

/** The day and AO of the fake PAX's newest row in the ledger, awards left out. */
export async function lastRow(name: string): Promise<{ day: string; aoId: string | null; kind: string }> {
  const [row] = await query<{ day: string; aoId: string | null; kind: string }>(
    name,
    `select activity_date::text as day, ao_id as "aoId", kind from ledger_entry
     where pax_id = 'fake-pax-1' and source <> 'evaluator' order by created_at desc limit 1`,
  );
  return row;
}

/**
 * Moves the season's first day to tomorrow behind UTC, which is today ahead of
 * it, as of now. Only later than the seeded day, so the seeded rules still apply.
 */
export async function opensTomorrowBehind(name: string, day: string) {
  await query(name, "update season set starts_on = $1 where starts_on <= $1", [day]);
}

/**
 * BEHIND and AHEAD both turn at 12:00 UTC. A test that starts within a minute
 * of it waits until it has passed, so no run crosses it.
 */
export async function clearOfTurn() {
  const now = Date.now();
  const noon = new Date(now);
  noon.setUTCHours(12, 0, 0, 0);
  if (noon.getTime() <= now) noon.setUTCDate(noon.getUTCDate() + 1);
  const wait = noon.getTime() - now;
  if (wait < 60_000) await new Promise((r) => setTimeout(r, wait + 1_000));
}

/** Puts an organizer on the sign-in list. The address is an example.com one. */
export async function addOrganizer(name: string, email: string) {
  await query(
    name,
    `insert into "user" (id, name, email, email_verified) values ('e2e-organizer', 'Fake Organizer', $1, true) on conflict do nothing`,
    [email],
  );
}

/** The Outpost the log tests post at. The seed has none. */
export const OUTPOST_AO = { id: "e2e-outpost", name: "Fake Outpost Ridge" };

/** Adds that Outpost, which meets every day. Safe to call again. */
export async function addOutpost(name: string) {
  await query(name, "insert into ao (id, name, kind) values ($1, $2, 'outpost') on conflict do nothing", [OUTPOST_AO.id, OUTPOST_AO.name]);
}

/** A hidden, unpriced one-tap special in the newest season, like the seeded placeholders. Returns its id. */
export async function addPlaceholder(name: string, title: string): Promise<string> {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const [row] = await query<{ id: string }>(
    name,
    `insert into activity (id, season_id, slug, name, hint, section, kind, status, sort, updated_by)
     select s.id || '-' || $1, s.id, $1, $2, '', 'special', 'claim', 'draft', 990, 'e2e'
     from season s order by s.starts_on desc limit 1
     on conflict do nothing
     returning id`,
    [slug, title],
  );
  if (!row) throw new Error(`${title} is already there`);
  return row.id;
}

/**
 * A published one-tap special in the newest season whose dates ended a week
 * ago, priced 2 on its first day and 7 from a later one. Safe to call again.
 * Retire it with `retireSpecial` when the test is done.
 */
export async function addExpiredSpecial(name: string, title: string) {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const [s] = await query<{ id: string; starts: string; ends: string }>(
    name,
    "select id, starts_on::text as starts, ends_on::text as ends from season order by starts_on desc limit 1",
  );
  const id = `${s.id}-${slug}`;
  const days = await query<{ first: string; last: string; change: string; before: string; after: string; outside: string }>(
    name,
    `select ($1::date + 1)::text as first, ($1::date + 7)::text as last, ($1::date + 3)::text as change,
            ($1::date + 2)::text as before, ($1::date + 4)::text as after, ($1::date + 9)::text as outside`,
    [s.starts],
  );
  const d = days[0];
  await query(
    name,
    `insert into activity (id, season_id, slug, name, hint, section, kind, status, sort, starts_on, ends_on, updated_by)
     values ($1, $2, $3, $4, '', 'special', 'claim', 'draft', 995, $5, $6, 'e2e') on conflict do nothing`,
    [id, s.id, slug, title, d.first, d.last],
  );
  await query(
    name,
    `insert into activity_rule (id, activity_id, version, points, cap_count, cap_period, per_ao, effective_from, created_by)
     values ($1 || '-v1', $1, 1, 2, 1, 'season', false, $2, 'e2e'), ($1 || '-v2', $1, 2, 7, 1, 'season', false, $3, 'e2e')
     on conflict do nothing`,
    [id, d.first, d.change],
  );
  await query(name, "update activity set status = 'published' where id = $1", [id]);
  return { id, ...d };
}

/** Hides a special from the log page again. What was earned stays. */
export async function retireSpecial(name: string, id: string) {
  await query(name, "update activity set status = 'retired' where id = $1", [id]);
}

/** Points on the fake PAX's newest ledger row. */
export async function lastPoints(name: string): Promise<number> {
  const [row] = await query<{ points: number }>(
    name,
    "select points from ledger_entry where pax_id = 'fake-pax-1' and source <> 'evaluator' order by created_at desc limit 1",
  );
  return row.points;
}

/** Runs one statement on a fake database, and returns its rows. */
export const run = <T = Record<string, unknown>>(name: string, sql: string, params: unknown[] = []) => query<T>(name, sql, params);

/**
 * Puts one tier one point above the fake PAX's total, so the next post crosses
 * it. Returns the season's own tiers to put back, and the invented tier's name.
 */
export async function tierJustAhead(name: string): Promise<{ restore: () => Promise<void>; tier: string }> {
  const [{ points }] = await query<{ points: number }>(
    name,
    "select coalesce(sum(points), 0)::int as points from ledger_entry where pax_id = 'fake-pax-1'",
  );
  const before = await query<{ id: string; tiers: unknown }>(name, "select id, tiers from season");
  const tier = "Fake Tier";
  await query(name, "update season set tiers = $1::jsonb", [JSON.stringify([{ name: tier, points: points + 1 }])]);
  return {
    tier,
    restore: async () => {
      for (const s of before) await query(name, "update season set tiers = $1::jsonb where id = $2", [JSON.stringify(s.tiers), s.id]);
    },
  };
}

/** Every price version of a special, as "points from day", oldest version first. */
export async function priceVersions(name: string, id: string): Promise<string[]> {
  const rows = await query<{ v: string }>(
    name,
    "select points || ' from ' || effective_from as v from activity_rule where activity_id = $1 order by version",
    [id],
  );
  return rows.map((r) => r.v);
}

/** A price another organizer saved while a page was open: the newest version again, with new points and a new start. */
export async function repriceElsewhere(name: string, id: string, points: number, from: string) {
  await query(
    name,
    `insert into activity_rule (id, activity_id, version, points, cap_count, cap_period, per_ao, effective_from, created_by)
     select activity_id || '-elsewhere', activity_id, version + 1, $2, cap_count, cap_period, per_ao, $3, 'e2e'
     from activity_rule where activity_id = $1 order by version desc limit 1`,
    [id, points, from],
  );
}

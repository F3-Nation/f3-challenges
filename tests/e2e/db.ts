import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

// Fake-only databases for the browser tests, apart from f3_challenges and
// f3_challenges_test. Each run drops and rebuilds them.
export const MAIN = "f3_challenges_e2e";
export const OPENS = "f3_challenges_e2e_opens";
/** For the attendance page with a fake F3 Nation API and key. Its own sign-in limits. */
export const F3 = "f3_challenges_e2e_f3";
/** For /me's 6 Pack and Gauntlet progress, with its own fake PAX's posts. */
export const AWARDS = "f3_challenges_e2e_awards";
/** Missing at first, so every page fails, then made, so they work again. */
export const DOWN = "f3_challenges_e2e_down";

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

/** Rows in the ledger for the fake PAX the tests sign in as. */
export async function ledgerRows(name: string): Promise<number> {
  const [row] = await query<{ n: string }>(name, "select count(*) as n from ledger_entry where pax_id = 'fake-pax-1'");
  return Number(row.n);
}

/** The day and AO of the fake PAX's newest row in the ledger. */
export async function lastRow(name: string): Promise<{ day: string; aoId: string | null; kind: string }> {
  const [row] = await query<{ day: string; aoId: string | null; kind: string }>(
    name,
    `select activity_date::text as day, ao_id as "aoId", kind from ledger_entry
     where pax_id = 'fake-pax-1' order by created_at desc limit 1`,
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

/** Runs one statement on a fake database, and returns its rows. */
export const run = <T = Record<string, unknown>>(name: string, sql: string, params: unknown[] = []) => query<T>(name, sql, params);

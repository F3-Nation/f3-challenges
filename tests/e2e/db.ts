import { Client } from "pg";

// Fake-only databases for the browser tests, apart from f3_challenges and
// f3_challenges_test. Each run drops and rebuilds them.
export const MAIN = "f3_challenges_e2e";
export const OPENS = "f3_challenges_e2e_opens";

const HOST = "postgresql://postgres:postgres@localhost:5432";
export const dbUrl = (name: string) => `${HOST}/${name}`;

// Etc/GMT+12 is UTC-12 and Etc/GMT-12 is UTC+12. Both are always on the same
// clock time, a day apart, so moving a season from BEHIND to AHEAD turns its
// date by exactly one day, at any hour the tests run.
export const DAY = 24 * 60 * 60 * 1000;
export const BEHIND = "Etc/GMT+12";
export const AHEAD = "Etc/GMT-12";

/** Moves every season in the database to another time zone. */
export async function setZone(name: string, zone: string) {
  const client = new Client({ connectionString: dbUrl(name) });
  await client.connect();
  try {
    await client.query("update season set timezone = $1", [zone]);
  } finally {
    await client.end();
  }
}

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

// Rebuilds the test database from the real migrations. Rows cannot be deleted
// from the ledger, so each run starts over instead of cleaning up.
export default async function setup() {
  const url = new URL(
    process.env.TEST_DATABASE_URL ??
      "postgresql://postgres:postgres@localhost:5432/f3_challenges_test",
  );
  const name = url.pathname.slice(1);
  if (!["localhost", "127.0.0.1"].includes(url.hostname) || !/_test$/.test(name))
    throw new Error("Tests only run on a local database whose name ends in _test");

  const adminUrl = new URL(url);
  adminUrl.pathname = "/postgres";
  const admin = new Client({ connectionString: adminUrl.href });
  await admin.connect();
  await admin.query(`drop database if exists "${name}" with (force)`);
  await admin.query(`create database "${name}"`);
  await admin.end();

  const client = new Client({ connectionString: url.href });
  await client.connect();
  await migrate(drizzle({ client }), { migrationsFolder: "db/migrations" });
  await client.end();
}

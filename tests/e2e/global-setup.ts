import { execFileSync } from "node:child_process";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { localToday } from "@/app/lib/dates";
import { AHEAD, dbUrl, MAIN, OPENS } from "./db";

/** Rebuilds a fake database, seeds it, and returns the personal link token. */
async function fresh(name: string, seedArgs: string[]): Promise<string> {
  const admin = new Client({ connectionString: dbUrl("postgres") });
  await admin.connect();
  await admin.query(`drop database if exists "${name}" with (force)`);
  await admin.query(`create database "${name}"`);
  await admin.end();

  const client = new Client({ connectionString: dbUrl(name) });
  await client.connect();
  await migrate(drizzle({ client }), { migrationsFolder: "db/migrations" });
  await client.end();

  // The seed prints a personal link. Keep only its token, and never print it.
  const out = execFileSync("npx", ["tsx", "scripts/seed-fake.ts", ...seedArgs], {
    env: { ...process.env, DATABASE_URL: dbUrl(name) },
    encoding: "utf8",
  });
  const token = /\/p\/([\w-]+)/.exec(out)?.[1];
  if (!token) throw new Error(`seed:fake on ${name} printed no personal link`);
  return token;
}

export default async function setup() {
  process.env.E2E_TOKEN_MAIN = await fresh(MAIN, []);
  // A season that opens tomorrow for a zone behind UTC, which is today ahead of it.
  const starts = localToday(AHEAD);
  process.env.E2E_TOKEN_OPENS = await fresh(OPENS, ["--starts", starts]);
}

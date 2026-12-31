import { execFileSync } from "node:child_process";
import { localToday } from "@/app/lib/dates";
import { claim } from "../helpers/run-database";
import { AHEAD, AWARDS, dbUrl, F3, MAIN, OPENS, rebuild, SEASON_FILE } from "./db";

/** Rebuilds a fake database, seeds it, and returns the personal link token. */
async function fresh(name: string, seedArgs: string[]): Promise<string> {
  await rebuild(name);

  // The seed prints a personal link. Keep only its token, and never print it.
  const out = execFileSync("npx", ["tsx", "scripts/seed-fake.ts", "--file", SEASON_FILE, ...seedArgs], {
    env: { ...process.env, DATABASE_URL: dbUrl(name) },
    encoding: "utf8",
  });
  const token = /\/p\/([\w-]+)/.exec(out)?.[1];
  if (!token) throw new Error(`seed:fake on ${name} printed no personal link`);
  return token;
}

export default async function setup() {
  const release = await claim(dbUrl("postgres"), process.env.E2E_RUN!);
  process.env.E2E_TOKEN_MAIN = await fresh(MAIN, []);
  // A season that opens tomorrow for a zone behind UTC, which is today ahead of it.
  const starts = localToday(AHEAD);
  process.env.E2E_TOKEN_OPENS = await fresh(OPENS, ["--starts", starts]);
  await fresh(F3, []);
  process.env.E2E_TOKEN_AWARDS = await fresh(AWARDS, []);
  return release;
}

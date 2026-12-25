import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { drizzle } from "drizzle-orm/node-postgres";
import { adjust } from "../app/lib/adjust";
import { addDays, localToday } from "../app/lib/dates";
import { hashSecret } from "../app/lib/ids";
import { credit, totals, voidEntry, type Result } from "../app/lib/ledger";
import { appPool } from "../db/client";
import * as schema from "../db/schema";
import { readSeasonFile } from "../db/season-file";
import { addOrganizer, dbUrl, drop, rebuild, run } from "../tests/e2e/db";

// Boots this checkout for cf:change and cf:screenshot (see CHANGE.md): a
// production build in the background, on its own fake database.
//   npx tsx scripts/cf-boot.ts up | down      CF_BOOT_PORT changes the port
const PORT = Number(process.env.CF_BOOT_PORT ?? 3231);
const APP_PORT = PORT + 1;
const DATABASE = `f3_challenges_cf_${PORT}`;
// The checks run in containers, which reach this machine by this name.
const ORIGIN = `http://host.docker.internal:${PORT}`;
const ORGANIZER = "organizer@example.com";
// /p/fake-alpha signs in as Fake Alpha. It exists in this fake database only.
const LINK = "fake-alpha";
const PID_FILE = ".next/cf-boot.pid";
const LOG_FILE = ".next/cf-boot.log";
const SEASON_FILE = "tests/fixtures/season.json";

// Points for the screenshots, on top of the seed: each PAX's final total, and on
// how many of the season's days so far each line is logged. One correction makes
// up the difference. PAX not listed here stay as seeded.
const SPREAD = [
  // PAX, total, q, second-f, one-on-one, serve, outpost
  ["fake-pax-1", 53, 6, 4, 3, 3, 2], // Fake Alpha, the viewer
  ["fake-pax-2", 78, 9, 8, 6, 4, 3], // Fake Bravo
  ["fake-pax-3", 104, 11, 11, 9, 6, 4], // Fake Charlie
  ["fake-pax-4", 53, 7, 5, 4, 2, 1], // Fake Delta, tied with the viewer
  ["fake-pax-5", 56, 6, 6, 4, 2, 2], // Fake Echo
  ["fake-pax-6", 41, 5, 4, 3, 1, 1], // Fake Foxtrot
  ["fake-pax-12", 0, 0, 0, 0, 0, 0], // Fake Lima
] as const;
const SPREAD_LINES = ["q", "second-f", "one-on-one", "serve", "outpost"] as const;

/** Writes the spread through the app's own code, so every cap holds. */
async function spread() {
  await run(
    DATABASE,
    "insert into ao (id, name, kind, meets_on) values ('fake-ao-outpost', 'Fake Outpost Ridge', 'outpost', '{0,1,2,3,4,5,6}')",
  );
  const pool = appPool(dbUrl(DATABASE));
  const db = drizzle({ client: pool, schema, casing: "snake_case" });
  const saved = async (writing: Promise<Result>) => {
    const result = await writing;
    if (!result.ok) throw new Error(`Spread: ${result.reason}`);
    return result.entry;
  };
  // The same season seed-fake just made: it started 14 days ago.
  const today = localToday(readSeasonFile(SEASON_FILE).season.timezone);
  const seasonId = `fake-${addDays(today, -14)}`;
  const tap = (paxId: string, slug: string, day: string, more: { aoId?: string; note?: string } = {}) =>
    saved(
      credit(db, {
        paxId,
        activityId: `${seasonId}-${slug}`,
        day,
        source: "pax",
        actor: `pax:${paxId}`,
        requestId: `cf-${paxId}-${slug}-${day}`,
        ...more,
      }),
    );
  try {
    for (const [paxId, , ...counts] of SPREAD) {
      for (const [line, slug] of SPREAD_LINES.entries()) {
        for (let i = 0; i < counts[line]; i++) {
          // Evenly back from today, one per day.
          const day = addDays(today, -Math.floor((i * 15) / counts[line]));
          await tap(paxId, slug, day, {
            aoId: slug === "outpost" ? "fake-ao-outpost" : slug === "q" ? "fake-ao-1" : undefined,
            note: paxId === "fake-pax-2" && slug === "serve" && i === 0 ? "Fake note for screenshots" : undefined,
          });
        }
      }
    }
    // One entry an organizer undid.
    const mistake = await tap("fake-pax-1", "long-ruck", addDays(today, -2));
    await saved(
      voidEntry(db, {
        entryId: mistake.id,
        actor: "cf-boot",
        source: "organizer",
        requestId: "cf-void",
        note: "Fake reason: logged by mistake",
      }),
    );
    const now = new Map((await totals(db, seasonId)).map((t) => [t.paxId, t.points]));
    for (const [paxId, total] of SPREAD) {
      const points = total - (now.get(paxId) ?? 0);
      if (points)
        await saved(
          adjust(db, { paxId, points, day: today, note: "Fake correction for screenshots", actor: "cf-boot", requestId: `cf-total-${paxId}` }),
        );
    }
  } finally {
    await pool.end();
  }
}

/** A PAX who has signed in and logged nothing since the season began, for the organizer's quiet list. */
async function addQuiet() {
  await run(DATABASE, "insert into pax (id, name, created_at) values ('fake-pax-quiet', 'Fake Mike', now() - interval '14 days')");
  await run(
    DATABASE,
    "insert into pax_token (id, pax_id, kind, token_hash, created_by) values ('cf-boot-quiet', 'fake-pax-quiet', 'session', $1, 'cf-boot')",
    [hashSecret(randomUUID())],
  );
}

const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  NODE_ENV: "production" as const,
  DATABASE_URL: dbUrl(DATABASE),
  BETTER_AUTH_URL: ORIGIN,
  BETTER_AUTH_SECRET: "cf-boot-only-better-auth-secret-not-used-anywhere-else",
  SIGN_IN_FLOOR_MS: "0",
};

const inUse = (port: number) =>
  new Promise<boolean>((done) => {
    const socket = connect(port, "127.0.0.1");
    socket.on("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.on("error", () => done(false));
  });

async function up() {
  // Next.js reads settings files by itself, and one could point at a real service.
  const settings = readdirSync(".").filter((f) => f.startsWith(".env") && f !== ".env.example");
  if (settings.length) throw new Error(`This checkout has ${settings.join(", ")}. Boot from a worktree without settings files.`);
  for (const port of [PORT, APP_PORT]) if (await inUse(port)) throw new Error(`Port ${port} is in use.`);

  await rebuild(DATABASE);
  execFileSync("npx", ["tsx", "scripts/seed-fake.ts", "--file", SEASON_FILE], { env, stdio: ["ignore", "ignore", "inherit"] });
  await run(
    DATABASE,
    "insert into pax_token (id, pax_id, kind, token_hash, created_by) values ('cf-boot-link', 'fake-pax-1', 'link', $1, 'cf-boot')",
    [hashSecret(LINK)],
  );
  await addOrganizer(DATABASE, ORGANIZER);
  await spread();
  await addQuiet();
  execFileSync("npx", ["next", "build"], { env, stdio: "inherit" });

  const log = openSync(LOG_FILE, "w");
  const server = spawn(process.execPath, [...process.execArgv, "scripts/cf-boot.ts", "serve"], {
    env: { ...env, CF_BOOT_PORT: String(PORT) },
    detached: true,
    stdio: ["ignore", log, log],
  });
  closeSync(log);
  server.unref();
  writeFileSync(PID_FILE, String(server.pid));
}

/** Next.js on APP_PORT, behind a small proxy on PORT that lets the browser containers sign in. */
function serve() {
  let code = "";
  const next = ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(APP_PORT)];
  const app = spawn(process.execPath, next, { env, stdio: ["ignore", "pipe", "inherit"] });
  app.stdout.on("data", (chunk: Buffer) => {
    code = /Organizer sign-in code: (\d+)/.exec(chunk.toString())?.[1] ?? code;
  });
  app.on("exit", () => process.exit(1));

  // Asks for an emailed code, reads it from the server's output and signs in
  // with it, as an organizer would. Each check signs in afresh, and one address
  // may ask for 3 codes a minute, so each time comes from a made-up address.
  let signIns = 0;
  async function signInOrganizer(): Promise<string[]> {
    signIns++;
    const from = `10.0.${(signIns >> 8) & 255}.${signIns & 255}`;
    const post = async (path: string, body: object) => {
      const res = await fetch(`http://127.0.0.1:${APP_PORT}/api/auth/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: ORIGIN, "X-Forwarded-For": from },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`${path} answered ${res.status}`);
      return res;
    };
    code = "";
    await post("email-otp/send-verification-otp", { email: ORGANIZER, type: "sign-in" });
    for (let i = 0; !code && i < 50; i++) await new Promise((r) => setTimeout(r, 100));
    return (await post("sign-in/email-otp", { email: ORGANIZER, otp: code })).headers.getSetCookie();
  }

  createServer((req, res) => {
    if (req.url === "/cf-boot/organizer") {
      signInOrganizer().then(
        (cookies) => res.writeHead(303, { Location: "/organizer", "Set-Cookie": cookies }).end(),
        (e: unknown) => res.writeHead(500).end(String(e)),
      );
      return;
    }
    // The front page as a visitor sees it, for a check that has already signed in.
    if (req.url === "/?signed-out") delete req.headers.cookie;
    const to = { host: "127.0.0.1", port: APP_PORT, method: req.method, path: req.url, headers: req.headers };
    const upstream = request(to, (answer) => {
      // A production build marks its cookies Secure, and a browser drops those over plain http.
      const cookies = answer.headers["set-cookie"]?.map((c) => c.replace(/;\s*secure/i, ""));
      res.writeHead(answer.statusCode ?? 502, { ...answer.headers, ...(cookies && { "set-cookie": cookies }) });
      answer.pipe(res);
    });
    upstream.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    req.pipe(upstream);
  }).listen(PORT, "127.0.0.1");
}

async function down() {
  // No pid file: this checkout booted nothing, and the database may be another one's.
  if (!existsSync(PID_FILE)) return;
  try {
    process.kill(-Number(readFileSync(PID_FILE, "utf8")), "SIGTERM");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
  }
  rmSync(PID_FILE);
  await drop(DATABASE);
}

async function main() {
  const command = process.argv[2];
  if (command === "up") await up();
  else if (command === "serve") serve();
  else if (command === "down") await down();
  else throw new Error("npx tsx scripts/cf-boot.ts up | down");
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

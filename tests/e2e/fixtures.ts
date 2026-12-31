import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test as base, expect, type Locator, type Page } from "@playwright/test";
import { localToday } from "@/app/lib/dates";
import { readSeasonFile } from "@/db/season-file";
import { fixtureState, serveFakeF3 } from "../helpers/fake-f3";
import { dbUrl, MAIN, SEASON_FILE } from "./db";

/** E2E_PORT, or one that nothing on this machine is using. */
async function freePort(): Promise<number> {
  if (process.env.E2E_PORT) return Number(process.env.E2E_PORT);
  const probe = createServer().listen(0);
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");
  return port;
}

// What the server prints, kept in memory and never shown: organizer sign-in
// codes are printed there outside production.
let output = "";

async function waitUntilUp(url: string, server: ChildProcess) {
  for (let i = 0; i < 120; i++) {
    if (server.exitCode !== null) throw new Error(`next start exited with ${server.exitCode}`);
    try {
      await fetch(url);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error(`next start did not answer at ${url}`);
}

/** An invented F3 name with no spaces, long enough to overflow a phone. */
export const LONG_F3_NAME = `Fake${"verylongnamewithoutanyspaces".repeat(3)}`;

/**
 * The fixtures with their newest workout today, plus one unlinked F3 user with
 * a long name. Served on a local port: the real F3 Nation API is never called.
 */
async function fakeF3Api() {
  const state = fixtureState(localToday(readSeasonFile(SEASON_FILE).season.timezone));
  const [newest] = state.events.slice(-1);
  state.attendance[newest.id] = [
    ...state.attendance[newest.id],
    { id: 99, userId: 730077, eventInstanceId: newest.id, isPlanned: false, attendanceType: "pax", user: { id: 730077, f3Name: LONG_F3_NAME } },
  ];
  return serveFakeF3(state);
}

/** The published site copy on a local port, in place of S3. */
async function fakeCopyFile(text: string) {
  const server = createServer((_, res) => res.end(text)).listen(0, "127.0.0.1");
  await once(server, "listening");
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => server.close() };
}

/**
 * Each worker runs `next start` on the fake database its tests ask for, so the
 * two databases never need two servers at once. With `fakeF3`, the server has
 * a made-up key and reads a fake F3 Nation API on this machine. With
 * `publishedCopy`, it reads that text as the published site copy.
 */
export const test = base.extend<object, { database: string; fakeF3: boolean; publishedCopy: string; server: string }>({
  database: [MAIN, { option: true, scope: "worker" }],
  fakeF3: [false, { option: true, scope: "worker" }],
  publishedCopy: ["", { option: true, scope: "worker" }],
  server: [
    async ({ database, fakeF3, publishedCopy }, provide) => {
      const f3 = fakeF3 ? await fakeF3Api() : null;
      const copy = publishedCopy ? await fakeCopyFile(publishedCopy) : null;
      const port = await freePort();
      const url = `http://localhost:${port}`;
      const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], {
        env: {
          ...process.env,
          DATABASE_URL: dbUrl(database),
          // Organizer sign-in checks the page's origin, and a production build
          // refuses Better Auth's built-in secret. Both are for tests only.
          BETTER_AUTH_URL: url,
          BETTER_AUTH_SECRET: "e2e-only-better-auth-secret-not-used-anywhere-else",
          // apiBase obeys F3_NATION_API_URL only for localhost off Lambda.
          COPY_URL: copy?.url ?? "",
          ...(f3 ? { F3_NATION_API_KEY: "e2e-fake-f3-key-not-a-real-one", F3_NATION_API_URL: f3.url } : {}),
        },
        stdio: ["ignore", "pipe", "inherit"],
      });
      server.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
      try {
        await waitUntilUp(url, server);
        await provide(url);
      } finally {
        if (server.exitCode === null) {
          server.kill();
          await once(server, "exit");
        }
        await f3?.close();
        copy?.close();
      }
    },
    { scope: "worker", timeout: 60_000 },
  ],
  baseURL: async ({ server }, provide) => provide(server),
});

export { expect };

/** Opens the fake PAX's personal link and taps Continue. */
export async function signIn(page: Page, token: string | undefined) {
  if (!token) throw new Error("No personal link token: run through npm run test:e2e");
  await page.goto(`/p/${token}`);
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname.startsWith("/p/")),
    page.getByRole("button", { name: /^Continue as/ }).click(),
  ]);
  await page.waitForURL("**/log");
  // The production build sets a Secure cookie, and WebKit on Linux will not
  // send one to plain-http localhost. Copy it over as a plain cookie.
  const session = /(?:^|\n)ic_pax=([^;]+)/.exec((await response.headerValue("set-cookie")) ?? "")?.[1];
  if (!session) throw new Error("Continue set no session cookie");
  await page.context().addCookies([{ name: "ic_pax", value: session, domain: "localhost", path: "/" }]);
}

/** What the page sees when the installed app comes back to the front. */
export const comeBackToFront = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

/** Focuses a field and expects its ring to be drawn, clear of the label above it. */
export async function expectRingClearsLabel(field: Locator) {
  await field.focus();
  const { drawn, gap } = await field.evaluate((el: HTMLInputElement) => {
    const s = getComputedStyle(el);
    const ring = Number.parseFloat(s.outlineWidth) + Number.parseFloat(s.outlineOffset);
    return {
      drawn: `${s.outlineStyle} ${s.outlineWidth}`,
      gap: el.getBoundingClientRect().top - ring - el.labels![0].getBoundingClientRect().bottom,
    };
  });
  expect(drawn).toBe("solid 2px");
  expect(gap).toBeGreaterThan(-0.5); // a rounded pixel, not the 4 px ring
}

/** Asks for an organizer sign-in code, and returns the one the server printed. */
export async function askForCode(page: Page, email: string): Promise<string> {
  await page.goto("/organizer/sign-in");
  const before = output.length;
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send me a code" }).click();
  await expect(page.getByLabel("Code")).toBeVisible();
  let code: string | undefined;
  await expect
    .poll(() => (code = /Organizer sign-in code: (\d+)/.exec(output.slice(before))?.[1]), { timeout: 10_000 })
    .toBeTruthy();
  return code!;
}

/** Signs in as an organizer through the sign-in page, with the code the server printed, and skips the passkey. */
export async function signInOrganizer(page: Page, email: string) {
  await page.getByLabel("Code").fill(await askForCode(page, email));
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("link", { name: "Skip for now" }).click();
  await page.waitForURL("**/organizer");
}

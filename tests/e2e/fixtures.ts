import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { test as base, expect, type Page } from "@playwright/test";
import { dbUrl, MAIN } from "./db";

const PORT = Number(process.env.E2E_PORT ?? 3217);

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

/**
 * Each worker runs `next start` on the fake database its tests ask for, so the
 * two databases never need two servers at once.
 */
export const test = base.extend<object, { database: string; server: string }>({
  database: [MAIN, { option: true, scope: "worker" }],
  server: [
    async ({ database }, provide) => {
      const url = `http://localhost:${PORT}`;
      const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], {
        env: { ...process.env, DATABASE_URL: dbUrl(database) },
        stdio: ["ignore", "ignore", "inherit"],
      });
      try {
        await waitUntilUp(url, server);
        await provide(url);
      } finally {
        if (server.exitCode === null) {
          server.kill();
          await once(server, "exit");
        }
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
  await page.getByRole("button", { name: /^Continue as/ }).click();
  await page.waitForURL("**/log");
}

/** What the page sees when the installed app comes back to the front. */
export const comeBackToFront = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

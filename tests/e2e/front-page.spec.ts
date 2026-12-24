import { MAIN, run } from "./db";
import { expect, signIn, test } from "./fixtures";

test("signed out, the front page and scorecard send no PAX name, as a page or as data", async ({ request }) => {
  const names = (await run<{ name: string }>(MAIN, "select name from pax")).map((r) => r.name);
  const scored = await run(MAIN, "select pax_id from ledger_entry group by pax_id having sum(points) > 0");
  expect(scored.length).toBeGreaterThan(1);
  expect(names.length).toBeGreaterThan(1);

  for (const [path, shows] of [
    ["/", "I have a code"],
    ["/scorecard", "scorecard"],
  ]) {
    for (const rsc of [false, true]) {
      const res = await request.get(path, { headers: rsc ? { RSC: "1" } : {} });
      expect(res.status()).toBe(200);
      expect(res.headers()["content-type"]).toContain(rsc ? "text/x-component" : "text/html");
      const body = await res.text();
      expect(body).toContain(shows);
      // By name, so a failure never prints the body.
      expect(names.filter((n) => body.includes(n))).toEqual([]);
    }
  }
});

test("signed out, the old leaderboard address ends at connect and shows no name", async ({ page }) => {
  const names = (await run<{ name: string }>(MAIN, "select name from pax")).map((r) => r.name);
  await page.goto("/ranks");
  await expect(page).toHaveURL(/\/connect$/);
  const body = await page.content();
  expect(names.filter((n) => body.includes(n))).toEqual([]);
});

test("a phone with a session that no longer works gets the front page", async ({ page }) => {
  await page.context().addCookies([{ name: "ic_pax", value: "fake-old-session", domain: "localhost", path: "/" }]);
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("link", { name: "I have a code" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Scorecard" })).toBeVisible();
});

test("signed in, the front page and the old addresses lead to today's pages", async ({ page }) => {
  await signIn(page, process.env.E2E_TOKEN_MAIN);
  for (const [from, to] of [
    ["/", "/log"],
    ["/ranks", "/board"],
    ["/profile/fake", "/log"],
    ["/challenges", "/scorecard"],
    ["/submit", "/log"],
    ["/ranks/submit", "/log"],
    ["/challenges/submit", "/log"],
  ]) {
    await page.goto(from);
    expect(new URL(page.url()).pathname, from).toBe(to);
  }
});

test("an unknown address says so and links to the front page", async ({ page }) => {
  const res = await page.goto("/fake-nowhere");
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "That page is not here." })).toBeVisible();
  await expect(page.getByRole("link", { name: "Front page" })).toHaveAttribute("href", "/");
});

test("the installed app starts on Log", async ({ request }) => {
  const manifest: unknown = await (await request.get("/manifest.webmanifest")).json();
  expect(manifest).toMatchObject({ id: "/", start_url: "/log" });
});

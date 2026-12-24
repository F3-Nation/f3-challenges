import { hashSecret } from "@/app/lib/ids";
import { AWARDS, run } from "./db";
import { expect, LONG_F3_NAME, signIn, test } from "./fixtures";

// The database whose tests make their own PAX, so rows planted here change no other file's counts.
test.use({ database: AWARDS });

/** Active PAX with points, best first, straight from the ledger. */
const standings = () =>
  run<{ id: string; name: string; points: number }>(
    AWARDS,
    `select p.id, p.name, sum(l.points)::int as points from ledger_entry l join pax p on p.id = l.pax_id
     where p.status = 'active' group by p.id, p.name having sum(l.points) > 0
     order by 3 desc, lower(p.name)`,
  );

/** A PAX of this file's own with a correction's worth of points. */
async function plant(name: string, points: number, status: "active" | "pending" = "active", id = `e2e-board-${crypto.randomUUID()}`) {
  await run(AWARDS, "insert into pax (id, name, status) values ($1, $2, $3) on conflict do nothing", [id, name, status]);
  await run(
    AWARDS,
    `insert into ledger_entry (id, season_id, pax_id, kind, source, activity_date, points, note, actor, request_id)
     select $1, id, $1, 'adjust', 'organizer', current_date - 3, $2, 'e2e', 'org:e2e', $1 from season limit 1
     on conflict do nothing`,
    [id, points],
  );
  return id;
}

test.beforeAll(async () => {
  // Two on one total, so the Board has a tie, and a name with nowhere to wrap.
  // Fixed ids: this runs once for each browser, and must add them once.
  await plant(LONG_F3_NAME, 33, "active", "e2e-board-long");
  await plant("Fake Board Twin", 33, "active", "e2e-board-twin");
});

test("the header adds up everyone, ties share a place, and nothing scrolls sideways at 320 px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await signIn(page, process.env.E2E_TOKEN_AWARDS);
  await page.goto("/board");
  const all = await standings();
  const together = all.reduce((sum, r) => sum + r.points, 0);
  const plate = page.getByRole("region", { name: "Everyone together" });
  await expect(plate.getByRole("heading", { level: 1, name: "Board" })).toBeVisible();
  await expect(plate).toContainText(`${together} points`);
  await expect(plate).toContainText(`points from ${all.length} PAX`);
  await expect(plate).not.toContainText(/Place|\d+(st|nd|rd|th)\b/);

  const rows = page.getByRole("heading", { name: "Everyone" }).locator("..").getByRole("listitem");
  await expect(rows).toHaveCount(all.length);
  const places = all.map((r) => all.findIndex((o) => o.points === r.points) + 1);
  expect(new Set(places).size).toBeLessThan(places.length);
  for (const [i, row] of (await rows.all()).entries()) await expect(row).toContainText(`Place ${places[i]}`);

  await expect(rows.filter({ hasText: LONG_F3_NAME })).toBeVisible();
  const mine = all.findIndex((r) => r.id === "fake-pax-1");
  await expect(rows.nth(mine)).toContainText("You");
  await expect(rows.nth(mine).getByRole("link")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test("a row opens that PAX's page, and Back returns to the Board", async ({ page }) => {
  await signIn(page, process.env.E2E_TOKEN_AWARDS);
  await page.goto("/board");
  const everyone = page.getByRole("heading", { name: "Everyone" }).locator("..");
  await everyone.getByRole("link", { name: /Fake Bravo/ }).click();
  await page.waitForURL("**/pax/fake-pax-2");
  await expect(page.getByRole("heading", { level: 1, name: "Fake Bravo" })).toBeVisible();
  await page.getByRole("link", { name: "Back to Board" }).click();
  await page.waitForURL("**/board");
  await expect(page.getByRole("heading", { name: "Around you" })).toBeVisible();
});

test("signed out, the Board and the old address send people to connect", async ({ page }) => {
  for (const path of ["/board", "/ranks"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/connect$/);
    await expect(page.getByText("Fake Bravo")).toHaveCount(0);
  }
});

test("a PAX waiting for approval sees one sentence and no other name, as a page or as data", async ({ page }) => {
  const link = crypto.randomUUID();
  const id = await plant(`Fake Waiting ${crypto.randomUUID().slice(0, 6)}`, 44, "pending");
  await run(AWARDS, "insert into pax_token (id, pax_id, kind, token_hash, created_by) values ($1, $2, 'link', $3, 'e2e')", [
    `${id}-link`,
    id,
    hashSecret(link),
  ]);
  await signIn(page, link);
  const names = (await run<{ name: string }>(AWARDS, "select name from pax where id <> $1", [id])).map((r) => r.name);
  const sentence = "The Board opens for you once an organizer approves you.";
  for (const rsc of [false, true]) {
    const res = await page.request.get("/board", { headers: rsc ? { RSC: "1" } : {} });
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain(rsc ? "text/x-component" : "text/html");
    expect(res.headers()["cache-control"]).toContain("no-store");
    const body = await res.text();
    expect(body).toContain(sentence);
    // By name, so a failure never prints the body.
    expect(names.filter((n) => body.includes(n))).toEqual([]);
  }
  await page.goto("/board");
  await expect(page.getByText(sentence)).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Board" })).toBeVisible();
});

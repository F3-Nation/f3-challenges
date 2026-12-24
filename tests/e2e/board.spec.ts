import type { Page } from "@playwright/test";
import { gapOf, namesOf } from "@/app/lib/around-you";
import { addDays, localToday } from "@/app/lib/dates";
import { hashSecret } from "@/app/lib/ids";
import { longDay } from "@/app/lib/log-lines";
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

/** Signs in as a PAX made for one test. */
async function signInAs(page: Page, id: string) {
  const link = crypto.randomUUID();
  await run(AWARDS, "insert into pax_token (id, pax_id, kind, token_hash, created_by) values ($1, $2, 'link', $3, 'e2e')", [
    `${id}-link`,
    id,
    hashSecret(link),
  ]);
  await signIn(page, link);
}

/** Takes a test's own PAX off the Board again, so the next browser starts the same. */
const hide = (id: string) => run(AWARDS, "update pax set status = 'hidden' where id = $1", [id]);

/** A credit for a challenge, and the row that undoes it when `undone`. */
async function creditFor(paxId: string, slug: string, undone = false) {
  const id = crypto.randomUUID();
  await run(
    AWARDS,
    `insert into ledger_entry (id, season_id, pax_id, activity_id, rule_id, kind, source, activity_date, points, claim_key, actor, request_id)
     select $1, a.season_id, $2, a.id, r.id, 'credit', 'organizer', current_date - 3, r.points, $1, 'org:e2e', $1
     from activity a join activity_rule r on r.activity_id = a.id where a.slug = $3 limit 1`,
    [id, paxId, slug],
  );
  if (undone)
    await run(
      AWARDS,
      `insert into ledger_entry (id, season_id, pax_id, kind, source, activity_date, points, voids_id, actor, request_id)
       select id || '-void', season_id, pax_id, 'void', 'organizer', activity_date, -points, id, 'org:e2e', id || '-void'
       from ledger_entry where id = $1`,
      [id],
    );
}

const aroundYou = (page: Page) => page.getByRole("heading", { name: "Around you" }).locator("..");

test.beforeAll(async () => {
  // Two on one total, so the Board has a tie, and a name with nowhere to wrap.
  // Fixed ids: this runs once for each browser, and must add them once.
  await plant(LONG_F3_NAME, 33, "active", "e2e-board-long");
  await plant("Fake Board Twin", 33, "active", "e2e-board-twin");
  await plant("Fake Board Below", 31, "active", "e2e-board-below");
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

test("Around you has the PAX ahead first, then you, then the PAX behind", async ({ page }) => {
  const id = await plant(`Fake Board Middle ${crypto.randomUUID().slice(0, 6)}`, 32);
  try {
    await signInAs(page, id);
    await page.goto("/board");
    const all = await standings();
    const at = (points: number) => all.filter((r) => r.points === points);
    const rows = aroundYou(page).getByRole("listitem");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText(`${namesOf(at(33))}1 ahead33`);
    // Two or more on one total have no one page to open.
    await expect(rows.nth(0).getByRole("link")).toHaveCount(0);
    await expect(rows.nth(1)).toContainText("You");
    await expect(rows.nth(1)).toContainText(`Place ${all.findIndex((r) => r.points === 32) + 1}`);
    await expect(rows.nth(2)).toContainText(`${namesOf(at(31))}1 back31`);
  } finally {
    await hide(id);
  }
});

test("a PAX with no points is told how to get a place, and then only posts that count are counted", async ({ page }) => {
  const id = `e2e-board-new-${crypto.randomUUID()}`;
  await run(AWARDS, "insert into pax (id, name) values ($1, $2)", [id, `Fake Board New ${id.slice(-6)}`]);
  try {
    await signInAs(page, id);
    await page.goto("/board");
    await expect(aroundYou(page)).toContainText("Log one post to get your place.");
    await expect(aroundYou(page).getByRole("listitem")).toHaveCount(0);

    // One post, one undone post, and a credit that is not a post.
    await creditFor(id, "post");
    await creditFor(id, "post", true);
    await creditFor(id, "q");
    const all = await standings();
    const mine = all.find((r) => r.id === id)!.points;
    // On a total of their own: a tie would say who with instead.
    const free = [...Array(10).keys()].find((n) => n >= mine && !all.some((r) => r.id !== id && r.points === n))!;
    if (free > mine)
      await run(
        AWARDS,
        `insert into ledger_entry (id, season_id, pax_id, kind, source, activity_date, points, note, actor, request_id)
         select $1, id, $1, 'adjust', 'organizer', current_date - 3, $2, 'e2e', 'org:e2e', $1 from season limit 1`,
        [id, free - mine],
      );
    await page.reload();
    await expect(aroundYou(page)).toContainText(/You1 post in\. /);
  } finally {
    await hide(id);
  }
});

test("before the first day it says when it opens, and once the season is over it asks nobody to log", async ({ page }) => {
  const id = `e2e-board-none-${crypto.randomUUID()}`;
  await run(AWARDS, "insert into pax (id, name) values ($1, $2)", [id, `Fake Board None ${id.slice(-6)}`]);
  const [was] = await run<{ starts: string; ends: string; zone: string }>(
    AWARDS,
    "select starts_on::text as starts, ends_on::text as ends, timezone as zone from season",
  );
  const dates = (from: string, to: string) => run(AWARDS, "update season set starts_on = $1, ends_on = $2", [from, to]);
  const today = localToday(was.zone);
  try {
    await signInAs(page, id);
    await dates(addDays(today, 3), addDays(today, 90));
    await page.goto("/board");
    await expect(page.getByText(`The Board opens on ${longDay(addDays(today, 3))}.`)).toBeVisible();
    await expect(page.getByText("Fake Bravo")).toHaveCount(0);

    await dates(addDays(today, -90), addDays(today, -40));
    await page.goto("/board");
    await expect(aroundYou(page)).toContainText("You have no points in this challenge.");
    await expect(page.getByText(/Log one post/)).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Fake Bravo/ })).toBeVisible();
  } finally {
    await dates(was.starts, was.ends);
    await hide(id);
  }
});

test("signed out, the Board and the old address send people to connect, and no name is sent", async ({ page }) => {
  const names = (await run<{ name: string }>(AWARDS, "select name from pax")).map((r) => r.name);
  expect(names).toContain("Fake Bravo");
  for (const path of ["/board", "/ranks"]) {
    // What the server sent, not only what is left on the screen after the redirect.
    for (const headers of [{}, { RSC: "1" }] as Record<string, string>[]) {
      const body = await (await page.request.get(path, { headers })).text();
      expect(names.filter((n) => body.includes(n))).toEqual([]);
    }
    await page.goto(path);
    await expect(page).toHaveURL(/\/connect$/);
    await expect(page.getByText("Fake Bravo")).toHaveCount(0);
  }
});

test("a PAX waiting for approval sees one sentence and no other name, as a page or as data", async ({ page }) => {
  const id = await plant(`Fake Waiting ${crypto.randomUUID().slice(0, 6)}`, 44, "pending");
  await signInAs(page, id);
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

test("a PAX pins another from their page, sees them on the Board, and unpins", async ({ page }) => {
  const id = await plant(`Fake Board Pinner ${crypto.randomUUID().slice(0, 6)}`, 20);
  const pinned = page.getByRole("heading", { name: "Pinned" }).locator("..");
  const empty = "Open any PAX and pin them to track them here. Only you see your pins.";
  try {
    await signInAs(page, id);
    await page.goto("/board");
    await expect(pinned).toContainText(empty);

    await page.goto("/pax/fake-pax-2");
    // By keyboard: the button keeps focus through the save. Safari does not focus a tapped button at all.
    await page.getByRole("button", { name: "Pin to track Fake Bravo" }).press("Enter");
    await expect(page.getByRole("status").filter({ hasText: /^Pinned$/ })).toBeAttached();
    await expect(page.getByRole("button", { name: "Unpin Fake Bravo" })).toBeFocused();

    await page.getByRole("link", { name: "Back to Board" }).click();
    await page.waitForURL("**/board");
    const theirs = (await standings()).find((r) => r.id === "fake-pax-2")!.points;
    await expect(pinned.getByRole("listitem")).toHaveCount(1);
    await expect(pinned.getByRole("listitem")).toContainText(`Fake Bravo${gapOf(theirs, 20)}${theirs}`);
    await pinned.getByRole("link", { name: /Fake Bravo/ }).click();
    await page.waitForURL("**/pax/fake-pax-2");

    await page.getByRole("button", { name: "Unpin Fake Bravo" }).click();
    await expect(page.getByRole("status").filter({ hasText: /^Unpinned$/ })).toBeAttached();
    await page.goto("/board");
    await expect(pinned).toContainText(empty);
  } finally {
    await hide(id);
  }
});

test("a pinned PAX at 0 or below has no place, and a viewer with no points sees totals, not gaps", async ({ page }) => {
  const tail = crypto.randomUUID().slice(0, 6);
  const none = `e2e-board-pin-none-${tail}`;
  const [viewer, docked] = [await plant(`Fake Board Viewer ${tail}`, 20), await plant(`Fake Board Docked ${tail}`, -3)];
  await run(AWARDS, "insert into pax (id, name) values ($1, $2)", [none, `Fake Board Empty ${tail}`]);
  const pin = (by: string, whom: string) => run(AWARDS, "insert into pax_pin (pax_id, pinned_pax_id) values ($1, $2)", [by, whom]);
  await pin(viewer, docked);
  await pin(viewer, none);
  await pin(none, viewer);
  const rows = page.getByRole("heading", { name: "Pinned" }).locator("..").getByRole("listitem");
  try {
    await signInAs(page, viewer);
    await page.goto("/board");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveText(`Fake Board Docked ${tail}23 back-3 points`);
    await expect(rows.nth(1)).toHaveText(`Fake Board Empty ${tail}20 back0 points`);
    // Below 0 with rows in the history is not "No points yet".
    await page.goto(`/pax/${docked}`);
    await expect(page.getByText("Not on the Board")).toBeVisible();
    await page.goto(`/pax/${none}`);
    await expect(page.getByText("No points yet")).toBeVisible();

    await page.context().clearCookies();
    await signInAs(page, none);
    await page.goto("/board");
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0)).toHaveText(new RegExp(`^Place \\d+Fake Board Viewer ${tail}20 points20 points$`));
  } finally {
    for (const id of [viewer, docked, none]) await hide(id);
  }
});

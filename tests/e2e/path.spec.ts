import type { Page } from "@playwright/test";
import { BEHIND, clearOfTurn, MAIN, setZone } from "./db";
import { expect, signIn, test } from "./fixtures";

// Each test's dates are read after this, so none of them crosses 12:00 UTC.
test.beforeEach(async ({ page }) => {
  await clearOfTurn();
  await setZone(MAIN, BEHIND);
  await signIn(page, process.env.E2E_TOKEN_MAIN);
  await page.goto("/me");
});

const goalCard = (page: Page) => page.getByRole("region", { name: "Your goal" });
const week = (page: Page) => page.getByRole("region", { name: "Your week" });
// A past day with no post is a link to /log?day=YYYY-MM-DD, in the strip or under last week.
const chips = (page: Page) => week(page).locator('a[href^="/log?day="]');
const goalButtons = (page: Page) => goalCard(page).locator("form").getByRole("button");
const paceLine = (page: Page) => goalCard(page).locator("[data-pace]");

/** Unfolds last week's days, when there are any. On a Monday they are the only ones. */
async function showLastWeek(page: Page) {
  const summary = week(page).locator("summary");
  if (await summary.count()) await summary.click();
}

const ofTier = (name: string) => new RegExp(`^${name} `);

/** Presses a goal button. Like signIn, copies the Secure cookie over, which WebKit on Linux drops on plain http. */
async function pickGoal(page: Page, name: string) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/me"),
    goalButtons(page).filter({ hasText: ofTier(name) }).click(),
  ]);
  const goal = /(?:^|\n)ic_goal=([^;]+)/.exec((await response.headerValue("set-cookie")) ?? "")?.[1];
  if (!goal) throw new Error("the goal button set no cookie");
  await page.context().addCookies([{ name: "ic_goal", value: goal, domain: "localhost", path: "/" }]);
}

test("a no-post day chip opens /log with that day picked", async ({ page }) => {
  await expect(week(page).getByRole("heading", { name: "This week" })).toBeVisible();
  await expect(week(page).locator("ol > li")).toHaveCount(7);
  await showLastWeek(page);
  await expect(week(page)).not.toContainText(/closes|expires/i);
  expect(await chips(page).count()).toBeGreaterThan(0);

  const chip = chips(page).first();
  const day = new URL((await chip.getAttribute("href"))!, "http://localhost").searchParams.get("day")!;
  expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await chip.click();
  await page.waitForURL(`**/log?day=${day}`);
  await expect(page.getByLabel("Day")).toHaveValue(day);
});

test("after a day link, the menu's Log link goes back to today", async ({ page }) => {
  await showLastWeek(page);
  const chip = chips(page).first();
  const day = new URL((await chip.getAttribute("href"))!, "http://localhost").searchParams.get("day")!;
  await chip.click();
  await page.waitForURL(`**/log?day=${day}`);
  await expect(page.getByLabel("Day")).toHaveValue(day);
  const today = await page.getByLabel("Day").locator("option").first().getAttribute("value");
  expect(today).not.toBe(day);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Log" }).click();
  await page.waitForURL("**/log");
  await expect(page.getByLabel("Day")).toHaveValue(today!);
});

test("each Log it for link names its line", async ({ page }) => {
  await page.locator("summary", { hasText: "Points still open" }).click();
  const links = page.getByRole("link", { name: /^Log it for / });
  expect(await links.count()).toBeGreaterThan(0);
  const names = await links.evaluateAll((all) => all.map((a) => a.getAttribute("aria-label")));
  expect(names.every((n) => /^Log it for .+: .+/.test(n ?? ""))).toBe(true);
  expect(new Set(names).size).toBe(names.length);
});

test("a day that is not one of the PAX's days leaves /log on Today", async ({ page }) => {
  await page.goto("/log");
  const today = await page.getByLabel("Day").inputValue();
  for (const day of ["2999-01-01", "2020-01-01", "2027-02-30", "not-a-day"]) {
    await page.goto(`/log?day=${day}`);
    await expect(page.getByLabel("Day")).toHaveValue(today);
  }
});

test("the goal buttons switch the pace line, and the goal survives a reload", async ({ page }) => {
  const buttons = goalButtons(page);
  const names = (await buttons.allTextContents()).map((t) => t.trim().split(" ")[0]);
  expect(names.length).toBeGreaterThan(1);
  const first = names[0];
  const last = names.at(-1)!;

  // Another tier, then back: each press moves the pressed button and the sentence.
  for (const name of [last, first]) {
    await pickGoal(page, name);
    await expect(buttons.filter({ hasText: ofTier(name) })).toHaveAttribute("aria-pressed", "true");
    await expect(paceLine(page)).toContainText(name);
    await expect(paceLine(page)).not.toContainText(/behind/i);
  }
  await pickGoal(page, last);
  await expect(paceLine(page)).toContainText(last);
  await expect(paceLine(page)).toContainText(/points a week|more by|reached/);

  await page.reload();
  await expect(buttons.filter({ hasText: ofTier(last) })).toHaveAttribute("aria-pressed", "true");
  await expect(buttons.filter({ hasText: ofTier(first) })).toHaveAttribute("aria-pressed", "false");
  await expect(paceLine(page)).toContainText(last);
});

test("the reminder link downloads a calendar file with no personal link in it", async ({ page, baseURL }) => {
  const link = page.getByRole("link", { name: "Add a daily reminder to your calendar" });
  await expect(link).toHaveAttribute("href", "/reminder.ics");
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toBe("reminder.ics");

  // Public: no cookie needed, and nothing in it names a person.
  const res = await page.context().request.get("/reminder.ics", { headers: { cookie: "" } });
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("text/calendar; charset=utf-8");
  const body = await res.text();
  expect(body).toContain("BEGIN:VCALENDAR\r\n");
  expect(body).toContain(`URL:${baseURL}/log\r\n`);
  expect(body).toMatch(/DTSTART:\d{8}T200000\r\n/);
  expect(body).not.toContain("/p/");
});

test("the chips, goal buttons and links are 44 px tall, and nothing overflows at 390 px", async ({ page }) => {
  await showLastWeek(page);
  await page.locator("summary", { hasText: "Points still open" }).click();
  const targets = page.locator("main").locator("a:visible, button:visible, summary:visible");
  expect(await targets.count()).toBeGreaterThan(3);
  for (const target of await targets.all()) {
    expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("when the browser refuses to copy, the first press shows the sentence selected", async ({ page }) => {
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: () => Promise.reject(new Error("refused")) },
      configurable: true,
    });
  });
  await page.getByRole("button", { name: "Copy my progress" }).click();
  const refused = page.getByRole("alert").filter({ hasText: "did not let the page copy" });
  await expect(refused).toBeVisible();
  const sentence = refused.locator("xpath=following-sibling::p[1]");
  const words = (await sentence.textContent())!.trim();
  expect(words.length).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString().trim())).toBe(words);
});

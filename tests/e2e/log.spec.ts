import type { Page, Route } from "@playwright/test";
import { addDays, localToday } from "@/app/lib/dates";
import { shortDay } from "@/app/lib/log-lines";
import { addExpiredSpecial, AHEAD, BEHIND, clearOfTurn, DAY, lastPoints, lastRow, ledgerRows, MAIN, retireSpecial, setZone, tierJustAhead } from "./db";
import { comeBackToFront, expect, signIn, test } from "./fixtures";

// Each test's dates are read after this, so none of them crosses 12:00 UTC.
test.beforeEach(async ({ page }) => {
  await clearOfTurn();
  await setZone(MAIN, BEHIND);
  await signIn(page, process.env.E2E_TOKEN_MAIN);
});

const updating = (page: Page) => page.getByText("Updating to today");
const mainButton = (page: Page) => page.locator("[data-main-action]");
const menu = (page: Page) => page.getByRole("navigation", { name: "Main" });
const loggedNotice = (page: Page) => page.getByRole("status").filter({ hasText: /^Logged:/ });
const notSaved = (page: Page) => page.getByText(/^That did not save/);
const newDayMessage = (page: Page) =>
  page.getByRole("status").filter({ hasText: "It's a new day. Check the date and tap again." });

/** Undoes the newest Logged notice, which leaves the database as it was. */
async function undoLogged(page: Page) {
  await loggedNotice(page).getByRole("button", { name: /^Undo/ }).click();
  await expect(page.getByText(/^Undone\./)).toBeVisible();
}

test("a new day locks every log button until the new Today arrives", async ({ page }) => {
  const before = localToday(BEHIND);
  const after = localToday(AHEAD);
  await page.clock.install();
  await page.goto("/log");
  const dayPicker = page.getByLabel("Day");
  // The big button, the line Log buttons, and the ones that open a form.
  const logButtons = page.locator("form button, li button");
  const secondF = page.getByRole("listitem").filter({ hasText: "2ndF event" }).getByRole("button", { name: "Log" });
  const outpost = page.getByRole("listitem").filter({ hasText: "Post at AO_Outpost" }).getByRole("button", { name: "Log" });
  await expect(dayPicker).toHaveValue(before);
  await expect(secondF).toBeEnabled();
  await expect(outpost).toBeEnabled();

  // The server's date turns, and the refresh is held back like slow signal.
  await setZone(MAIN, AHEAD);
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route(
    (url) => url.pathname === "/log",
    async (route) => {
      if (route.request().headers()["next-action"]) await held;
      await route.continue();
    },
  );
  await page.clock.setSystemTime(Date.now() + DAY);
  await comeBackToFront(page);

  await expect(secondF).toBeDisabled();
  await expect(outpost).toBeDisabled();
  expect(await logButtons.count()).toBeGreaterThan(2);
  for (const button of await logButtons.all()) await expect(button).toBeDisabled();
  await expect(updating(page)).toBeVisible();
  await expect(dayPicker).toHaveValue(before);

  release();
  await expect(dayPicker).toHaveValue(after);
  await expect(dayPicker.locator("option:checked")).toHaveText(/^Today/);
  await expect(updating(page)).toBeHidden();
  await expect(secondF).toBeEnabled();
});

test("a page left on screen turns over at midnight", async ({ page }) => {
  const before = localToday(BEHIND);
  const after = localToday(AHEAD);
  // Ten seconds before midnight on `before`, in the zone behind UTC.
  await page.clock.install({ time: Date.parse(`${addDays(before, 1)}T12:00:00Z`) - 10_000 });
  await page.goto("/log");
  const dayPicker = page.getByLabel("Day");
  await expect(dayPicker).toHaveValue(before);

  await page.clock.runFor(5_000);
  await expect(updating(page)).toBeHidden();
  await setZone(MAIN, AHEAD);
  await page.clock.runFor(10_000);

  await expect(dayPicker).toHaveValue(after);
  await expect(updating(page)).toBeHidden();
});

test("a tap on yesterday's page brought back by Back logs nothing and shows today", async ({ page }) => {
  const before = localToday(BEHIND);
  const after = localToday(AHEAD);
  await page.goto("/log");
  await page.getByRole("link", { name: "Me", exact: true }).click();
  await page.waitForURL("**/me");

  // The server's date turns. This phone's clock is a moment behind, so only the server knows.
  await setZone(MAIN, AHEAD);
  await page.goBack();
  await page.waitForURL("**/log");
  const dayPicker = page.getByLabel("Day");
  await expect(dayPicker).toHaveValue(before);
  await page.getByLabel(/^AO/).selectOption({ label: "Fake AO South" });
  const rows = await ledgerRows(MAIN);
  await page.getByRole("button", { name: /I was there/ }).click();

  await expect(dayPicker).toHaveValue(after);
  await expect(updating(page)).toBeHidden();
  await expect(page.getByText(/^Logged:/)).toBeHidden();
  expect(await ledgerRows(MAIN)).toBe(rows);
});

test("an AO that does not meet on the picked day is offered only after Show all AOs, for that day only", async ({ page }) => {
  await page.goto("/log");
  const dayPicker = page.getByLabel("Day");
  const aoPicker = page.getByLabel(/^AO/);
  const west = aoPicker.locator("option", { hasText: "Fake AO West" });
  const showAll = page.getByRole("button", { name: "Show all AOs" });
  // Fake AO West meets Monday, Wednesday and Friday. Two days it does not: its own picker is never read.
  const offDays = (await dayPicker.locator("option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value)))
    .filter((d) => ![1, 3, 5].includes(new Date(`${d}T00:00:00Z`).getUTCDay()))
    .slice(0, 2);
  expect(offDays).toHaveLength(2);

  await dayPicker.selectOption(offDays[0]);
  await expect(west).toHaveCount(0);
  await expect(showAll).toBeVisible();
  expect((await showAll.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await showAll.click();
  await expect(west).toHaveCount(1);
  await expect(showAll).toBeHidden();

  // Another day takes it away again, and the link comes back.
  await dayPicker.selectOption(offDays[1]);
  await expect(west).toHaveCount(0);
  await expect(showAll).toBeVisible();

  // Logging at it still works after Show all AOs: the server never reads the schedule.
  await showAll.click();
  await aoPicker.selectOption({ label: "Fake AO West" });
  await mainButton(page).click();
  await expect(loggedNotice(page)).toBeVisible();
  expect(await lastRow(MAIN)).toEqual({ day: offDays[1], aoId: "fake-ao-4", kind: "credit" });
  await undoLogged(page);
});

/** The Day choices on the page, split by whether Fake AO West (Monday, Wednesday, Friday) meets. */
async function westDays(page: Page) {
  const days = await page
    .getByLabel("Day")
    .locator("option")
    .evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  const meets = (d: string) => [1, 3, 5].includes(new Date(`${d}T00:00:00Z`).getUTCDay());
  return { on: days.find(meets)!, off: days.find((d) => !meets(d))! };
}

test("Show all AOs moves focus to the AO picker and never brings back an AO picked on another day", async ({ page }) => {
  await page.goto("/log");
  const dayPicker = page.getByLabel("Day");
  const aoPicker = page.getByLabel(/^AO/);
  const { on, off } = await westDays(page);

  await dayPicker.selectOption(on);
  await aoPicker.selectOption({ label: "Fake AO West" });
  await dayPicker.selectOption(off);
  await expect(aoPicker).not.toHaveValue("fake-ao-4");
  await page.getByRole("button", { name: "Show all AOs" }).click();
  await expect(aoPicker).toBeFocused();
  await expect(aoPicker).not.toHaveValue("fake-ao-4");
  await expect(mainButton(page)).not.toContainText("Fake AO West");
});

test("the Q a beatdown AO picker offers only AOs that meet that day, until Show all AOs", async ({ page }) => {
  await page.goto("/log");
  const { off } = await westDays(page);
  await page.getByLabel("Day").selectOption(off);
  const q = page.getByRole("listitem").filter({ hasText: "Q a beatdown" });
  await q.getByRole("button", { name: "Log" }).click();
  const west = q.getByLabel("AO").locator("option", { hasText: "Fake AO West" });
  await expect(west).toHaveCount(0);
  await page.getByRole("button", { name: "Show all AOs" }).click();
  await expect(west).toHaveCount(1);
});

test("a Logged notice and its Undo survive the new-day refresh", async ({ page }) => {
  const after = localToday(AHEAD);
  await page.clock.install();
  await page.goto("/log");
  const aoPicker = page.getByLabel(/^AO/);
  await aoPicker.selectOption({ label: "Fake AO East" });
  const picked = await aoPicker.inputValue();
  await page.getByRole("button", { name: /I was there/ }).click();
  const notice = page.getByRole("status").filter({ hasText: /^Logged:/ });
  await expect(notice).toBeVisible();

  await setZone(MAIN, AHEAD);
  const now = await page.evaluate(() => Date.now());
  await page.clock.setSystemTime(now + DAY);
  await comeBackToFront(page);
  await expect(page.getByLabel("Day")).toHaveValue(after);
  await expect(updating(page)).toBeHidden();

  await expect(notice).toBeVisible();
  await expect(aoPicker).toHaveValue(picked);
  // The phone's clock back in step with the server's, then undo, which also
  // leaves the database as it was.
  await page.clock.setSystemTime(now);
  await notice.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText(/^Undone\./)).toBeVisible();
});

test("on a phone, logging from far down Also log keeps the notice and its Undo on screen", async ({ page }) => {
  await page.goto("/log");
  // A one-tap line near the end of the list, so the page is scrolled well past the top.
  const log = page.getByRole("listitem").filter({ hasText: "Read Freed to Lead" }).getByRole("button", { name: "Log" });
  await log.evaluate((el) => el.scrollIntoView({ block: "center" }));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  await log.click();
  const notice = loggedNotice(page);
  await expect(notice).toBeInViewport({ ratio: 1 });
  await expect(notice.getByRole("button", { name: "Undo" })).toBeInViewport({ ratio: 1 });
  await undoLogged(page);
  await expect(page.getByText(/^Undone\./)).toBeInViewport({ ratio: 1 });
});

test("the Logged notice slims to one line after a few seconds, moves nothing, and keeps Undo until it is closed", async ({ page }) => {
  await page.clock.install();
  await page.goto("/log");
  const log = page.getByRole("button", { name: "Log 2ndF event", exact: true });
  // The line, not its button: once logged, the button gives way to the word.
  const line = page.getByRole("listitem").filter({ hasText: "2ndF event" });
  const y = async () => (await line.boundingBox())!.y;
  const at = await y();
  await log.click();
  const notice = loggedNotice(page);
  await expect(notice).toHaveAttribute("data-slim", "false");
  await expect(notice.getByText(/Total/)).toBeVisible();
  const full = (await notice.boundingBox())!.height;
  expect(await y()).toBe(at);

  await page.clock.runFor(3_100);
  await expect(notice).toHaveAttribute("data-slim", "true");
  await expect(notice.getByText(/Total/)).toBeHidden();
  expect((await notice.boundingBox())!.height).toBeLessThan(full);
  expect(await y()).toBe(at);
  await expect(notice).toBeInViewport({ ratio: 1 });
  const [n, bar] = [(await notice.boundingBox())!, (await menu(page).boundingBox())!];
  expect(n.y + n.height).toBeLessThanOrEqual(bar.y);
  await page.clock.runFor(60_000);
  for (const name of [/^Undo 2ndF event/, "Close this message"]) {
    const box = (await notice.getByRole("button", { name }).boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  await undoLogged(page);
  await expect(page.getByLabel("Day")).toBeFocused();
  await page.getByRole("button", { name: "Close this message" }).click();
  await expect(page.getByText(/^Undone\./)).toBeHidden();
  await expect(page.getByLabel("Day")).toBeFocused();
});

test("closing a notice at the end of the page moves no line", async ({ page }) => {
  await page.goto("/log");
  await page.getByRole("button", { name: "Log 2ndF event", exact: true }).click();
  await undoLogged(page);
  const close = page.getByRole("button", { name: "Close this message" });
  await expect(close).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const last = page.locator("main li:visible").last();
  const at = (await last.boundingBox())!.y;
  await close.click();
  await expect(close).toBeHidden();
  expect((await last.boundingBox())!.y).toBe(at);
});

test("with text at 200% the total stays on one line and nothing scrolls sideways", async ({ page }) => {
  for (const path of ["/log", "/me"]) {
    await page.goto(path);
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    const number = page.getByRole("region", { name: "Your total" }).getByText(/^\d+ points$/);
    const lines = await number.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el.firstChild!);
      return range.getClientRects().length;
    });
    expect(lines, path).toBe(1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
});

test("a button reached by keyboard is never under the Logged notice or the bottom bar", async ({ page }) => {
  await page.goto("/log");
  await page.getByRole("button", { name: "Log 2ndF event", exact: true }).click();
  const notice = loggedNotice(page);
  await expect(notice).toHaveAttribute("data-slim", "true");
  const buttons = page.getByRole("listitem").getByRole("button", { name: /^Log / });
  await page.evaluate(() => window.scrollTo(0, 0));
  for (const button of await buttons.all()) {
    await button.focus();
    const [b, n] = [(await button.boundingBox())!, (await notice.boundingBox())!];
    const bar = (await menu(page).boundingBox())!;
    expect(b.y + b.height, (await button.getAttribute("aria-label"))!).toBeLessThanOrEqual(Math.min(n.y, bar.y));
  }
  await undoLogged(page);
});

test("an Undo that does not save says so without squeezing the words beside it", async ({ page }) => {
  await page.goto("/log");
  await page.getByRole("button", { name: "Log 2ndF event", exact: true }).click();
  await expect(loggedNotice(page)).toHaveAttribute("data-slim", "true");
  const offline = (route: Route) => (route.request().method() === "POST" ? route.abort() : route.fallback());

  for (const [path, box] of [
    ["/log", loggedNotice(page)],
    ["/me", page.getByRole("listitem").filter({ has: page.getByRole("button", { name: /^Undo 2ndF event/ }) })],
  ] as const) {
    if (path === "/me") await page.goto(path);
    const words = box.getByText("2ndF event");
    const width = (await words.boundingBox())!.width;
    await page.route("**/*", offline);
    await box.getByRole("button", { name: /^Undo/ }).click();
    await expect(box.getByRole("alert")).toContainText("That did not save.");
    expect((await words.boundingBox())!.width).toBe(width);
    expect((await box.boundingBox())!.height).toBeLessThan(140);
    await page.unroute("**/*", offline);
  }
  await page.getByRole("button", { name: /^Undo 2ndF event/ }).click();
  await expect(page.getByText(/^Undone\./)).toBeInViewport({ ratio: 1 });
});

test("the menu's Log link puts a day picked by hand back to today", async ({ page }) => {
  await page.goto("/log");
  const dayPicker = page.getByLabel("Day");
  const today = await dayPicker.inputValue();
  await dayPicker.selectOption({ index: 3 });
  await expect(dayPicker).not.toHaveValue(today);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Log", exact: true }).click();
  await expect(dayPicker).toHaveValue(today);
});

for (const width of [320, 390, 1280]) {
  test(`at ${width} px the menu marks the page, its links are 44 px tall and nothing scrolls sideways`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    for (const [path, link, current] of [
      ["/log", "Log", "page"],
      ["/me", "Me", "page"],
      // A screen under Me marks its tab.
      ["/scorecard", "Me", "true"],
    ]) {
      await page.goto(path);
      await expect(menu(page).getByRole("link", { name: link, exact: true })).toHaveAttribute("aria-current", current);
      await expect(menu(page).locator("[aria-current]")).toHaveCount(1);
      for (const tab of await menu(page).getByRole("link").all()) {
        expect((await tab.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
  });
}

test("Scorecard and Install sit under Me, with a way back", async ({ page }) => {
  for (const [link, path] of [
    ["Scorecard", "/scorecard"],
    ["Put Iron Clad on your home screen", "/install"],
  ]) {
    await page.goto("/me");
    await page.getByRole("link", { name: link }).click();
    await page.waitForURL(`**${path}`);
    await expect(menu(page).getByRole("link", { name: "Me", exact: true })).toHaveAttribute("aria-current", "true");
    await page.getByRole("link", { name: "Back to Me" }).click();
    await page.waitForURL("**/me");
  }
});

test("signed out, the scorecard and Install have no menu, only the way to the front page", async ({ page, context }) => {
  await context.clearCookies();
  for (const path of ["/scorecard", "/install"]) {
    await page.goto(path);
    await expect(page.getByRole("link", { name: "Front page" })).toHaveAttribute("href", "/");
    await expect(menu(page)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Back to Me" })).toHaveCount(0);
  }
});

test("each Log button and Undo button names its line", async ({ page }) => {
  await page.goto("/log");
  const buttons = page.getByRole("listitem").getByRole("button", { name: /^Log / });
  expect(await buttons.count()).toBeGreaterThan(3);
  const names = await buttons.evaluateAll((all) => all.map((b) => b.getAttribute("aria-label")));
  expect(new Set(names).size).toBe(names.length);

  // A line with a form: its toggle and its send button both name the line.
  await page.getByRole("button", { name: "Log Q a beatdown", exact: true }).click();
  await expect(page.getByRole("button", { name: "Close Q a beatdown", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Log for .+: Q a beatdown$/ })).toBeVisible();

  await page.getByRole("button", { name: "Log 2ndF event", exact: true }).click();
  const undo = loggedNotice(page).getByRole("button", { name: /^Undo 2ndF event, / });
  await expect(undo).toBeVisible();
  await page.goto("/me");
  await page.getByRole("button", { name: /^Undo 2ndF event, / }).first().click();
  await expect(page.getByRole("button", { name: /^Undo 2ndF event, / })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Saving" })).toHaveCount(0);

  // Two entries on one line and day differ by their note.
  await page.goto("/log");
  for (const note of ["Fake One", "Fake Two"]) {
    await page.getByRole("button", { name: /^Log Bring an FNG/ }).click();
    await page.getByLabel("Note").fill(note);
    await page.getByRole("button", { name: /^Log for .+: Bring an FNG/ }).click();
    await expect(loggedNotice(page)).toBeVisible();
    await expect(page.getByLabel("Note")).toHaveCount(0);
  }
  await page.goto("/me");
  for (const note of ["Fake One", "Fake Two"]) {
    const one = page.getByRole("button", { name: new RegExp(`^Undo Bring an FNG.*, ${note}, `) });
    await expect(one).toHaveCount(1);
    await one.click();
    await expect(one).toHaveCount(0);
    // The button is called Saving until the undo lands, and leaving sooner could drop it.
    await expect(page.getByRole("button", { name: "Saving" })).toHaveCount(0);
  }
});

test("a new day found offline waits for the signal, then shows today", async ({ page, context }) => {
  const after = localToday(AHEAD);
  await page.clock.install();
  await page.goto("/log");
  await page.getByLabel(/^AO/).selectOption({ label: "Fake AO East" });

  await setZone(MAIN, AHEAD);
  await context.setOffline(true);
  // A tap with no signal leaves a notice that belongs to the old day.
  await mainButton(page).click();
  await expect(notSaved(page)).toBeVisible();
  await page.clock.setSystemTime(Date.now() + DAY);
  await comeBackToFront(page);
  await expect(updating(page)).toBeVisible();
  const retry = page.getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(page.getByText(/No signal/)).toBeVisible();
  await expect(page).toHaveURL(/\/log$/);

  await context.setOffline(false);
  await expect(page.getByLabel("Day")).toHaveValue(after);
  await expect(updating(page)).toBeHidden();
  await expect(page.getByRole("button", { name: /I was there/ })).toBeVisible();
  await expect(notSaved(page)).toBeHidden();
});

test("a tap refused for a new day says so, and the tap after it logs the new day and names it", async ({
  page,
  context,
}) => {
  const after = localToday(AHEAD);
  await page.goto("/log");
  await page.getByLabel(/^AO/).selectOption({ label: "Fake AO South" });
  const south = await page.getByLabel(/^AO/).inputValue();
  await context.setOffline(true);
  await mainButton(page).click();
  await expect(notSaved(page)).toBeVisible();

  // Back online after midnight. The phone's clock is a moment behind, so only the server knows.
  await setZone(MAIN, AHEAD);
  await context.setOffline(false);
  const rows = await ledgerRows(MAIN);
  await mainButton(page).click();
  await expect(page.getByLabel("Day")).toHaveValue(after);
  await expect(updating(page)).toBeHidden();
  await expect(newDayMessage(page)).toBeVisible();
  await expect(notSaved(page)).toBeHidden();
  expect(await ledgerRows(MAIN)).toBe(rows);

  // Tapped again as the message says, it logs the new day and the notice names it.
  await mainButton(page).click();
  await expect(loggedNotice(page)).toContainText(`for ${shortDay(after)}.`);
  await expect(newDayMessage(page)).toBeHidden();
  expect(await lastRow(MAIN)).toEqual({ day: after, aoId: south, kind: "credit" });
  await undoLogged(page);
});

test("an undo on my page refused for a new day says so, and the next tap undoes", async ({ page }) => {
  await page.goto("/log");
  await page.getByLabel(/^AO/).selectOption({ label: "Fake AO East" });
  await mainButton(page).click();
  await expect(loggedNotice(page)).toBeVisible();
  await page.getByRole("link", { name: "Me", exact: true }).click();
  await page.waitForURL("**/me");

  await setZone(MAIN, AHEAD);
  const row = page
    .getByRole("listitem")
    .filter({ hasText: "Fake AO East" })
    .filter({ has: page.getByRole("button", { name: "Undo" }) });
  await expect(row).toHaveCount(1);
  const rows = await ledgerRows(MAIN);
  await row.getByRole("button", { name: "Undo" }).click();
  await expect(row.getByRole("status")).toHaveText("It's a new day. Check the date and tap again.");
  await expect(updating(page)).toBeHidden();
  expect(await ledgerRows(MAIN)).toBe(rows);

  await row.getByRole("button", { name: "Undo" }).click();
  // The row leaves the list, and the database has one more.
  await expect.poll(() => ledgerRows(MAIN)).toBe(rows + 1);
  await expect(row).toHaveCount(0);
});

test("Log and Undo say Saving and are disabled from the tap until the answer", async ({ page }) => {
  await page.goto("/log");
  await page.getByLabel(/^AO/).selectOption({ label: "Fake AO East" });
  // Weak signal: every log and undo takes two seconds to answer.
  let posts = 0;
  await page.route(
    (url) => url.pathname === "/log",
    async (route) => {
      if (route.request().headers()["next-action"]) {
        posts++;
        await new Promise((r) => setTimeout(r, 2_000));
      }
      await route.continue();
    },
  );

  const main = mainButton(page);
  await main.click();
  await expect(main).toBeDisabled({ timeout: 100 });
  await expect(main).toContainText("Saving", { timeout: 100 });
  await main.click({ force: true });
  await expect(loggedNotice(page)).toBeVisible();
  expect(posts).toBe(1);

  // Undo comes before Close. By place, because its name changes to Saving.
  const undo = loggedNotice(page).getByRole("button").first();
  await undo.click();
  await expect(undo).toBeDisabled({ timeout: 100 });
  await expect(undo).toHaveText("Saving", { timeout: 100 });
  await undo.click({ force: true });
  await expect(page.getByText(/^Undone\./)).toBeVisible();
  expect(posts).toBe(2);
});

test("after Back in Safari, the pickers show what the next tap logs", async ({ page, browserName }) => {
  test.skip(browserName !== "webkit", "WebKit restores old picker values on Back; Chromium does not");
  await page.goto("/log");
  const dayPicker = page.getByLabel("Day");
  const aoPicker = page.getByLabel(/^AO/);
  // Yesterday, by its date: the options sit in week groups, so no index means a day.
  await dayPicker.selectOption(addDays(localToday(BEHIND), -1));
  await aoPicker.selectOption({ label: "Fake AO South" });
  await expect(mainButton(page)).toContainText("Fake AO South");

  // A full-page visit by address, then Back.
  await page.goto("/scorecard");
  await page.goBack();
  await page.waitForURL("**/log");

  // Once the page has loaded, the button says what the pickers show.
  const shown = { day: "", aoId: "" };
  await expect(async () => {
    shown.day = await dayPicker.inputValue();
    shown.aoId = await aoPicker.inputValue();
    const aoName = await aoPicker.locator("option:checked").textContent();
    expect(await mainButton(page).textContent()).toContain(`${aoName}, ${shortDay(shown.day)}`);
  }).toPass({ timeout: 5_000 });

  await mainButton(page).click();
  await expect(loggedNotice(page)).toContainText(`for ${shortDay(shown.day)}.`);
  expect(await lastRow(MAIN)).toEqual({ ...shown, kind: "credit" });
  await undoLogged(page);
});

test("the Day, AO and Outpost pickers are at least 44 px tall", async ({ page }) => {
  await page.goto("/log");
  const outpostRow = page.getByRole("listitem").filter({ hasText: "Post at AO_Outpost" });
  await outpostRow.getByRole("button", { name: "Log" }).click();
  for (const picker of [
    page.getByLabel("Day"),
    page.getByLabel(/^AO/),
    page.getByLabel("Outpost AO"),
  ]) {
    const box = await picker.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
});

test("the Day select is grouped by week, and a day ten days back logs and undoes", async ({ page }) => {
  await page.goto("/log");
  const dayPicker = page.getByLabel("Day");
  const groups = dayPicker.locator("optgroup");
  expect(await groups.count()).toBeGreaterThanOrEqual(2);
  await expect(groups.first()).toHaveAttribute("label", "This week");
  await expect(groups.nth(1)).toHaveAttribute("label", "Last week");

  const day = addDays(localToday(BEHIND), -10);
  await dayPicker.selectOption(day);
  await expect(dayPicker).toHaveValue(day);
  await page.getByLabel(/^AO/).selectOption({ label: "Fake AO South" });
  const south = await page.getByLabel(/^AO/).inputValue();
  await mainButton(page).click();
  await expect(loggedNotice(page)).toContainText(`for ${shortDay(day)}.`);
  expect(await lastRow(MAIN)).toEqual({ day, aoId: south, kind: "credit" });
  await undoLogged(page);
});

test("a special that has ended is under Earlier specials, and logs at the price in force on the day", async ({ page }) => {
  const special = await addExpiredSpecial(MAIN, "Fake old special");
  try {
    await page.goto("/log");
    const earlier = page.locator("details", { hasText: "Earlier specials" });
    await expect(earlier).toBeVisible();
    await earlier.getByText(/^Earlier specials/).click();
    const line = earlier.getByRole("listitem").filter({ hasText: "Fake old special" });
    const dayPicker = page.getByLabel("Day");

    // After the price change it shows 7, and after the special's last day it is not open.
    await dayPicker.selectOption(special.after);
    await expect(line).toContainText("7 points");
    await dayPicker.selectOption(special.outside);
    await expect(line).toContainText("Not open that day");

    // Before the change it shows 2, and the ledger row has 2.
    await dayPicker.selectOption(special.before);
    await expect(line).toContainText("2 points");
    await line.getByRole("button", { name: "Log" }).click();
    await expect(loggedNotice(page)).toContainText(`Logged: Fake old special for ${shortDay(special.before)}. +2.`);
    expect(await lastPoints(MAIN)).toBe(2);
    await undoLogged(page);
  } finally {
    await retireSpecial(MAIN, special.id);
  }
});

test.describe("a log that crosses a tier", () => {
  // The season's own tiers are put back after, so no other test sees this one.
  let restore = async () => {};
  test.afterEach(async () => {
    await restore();
    restore = async () => {};
  });

  test("says so in the notice, on the log that crosses and again after an undo", async ({ page }) => {
    const ahead = await tierJustAhead(MAIN);
    restore = ahead.restore;
    await page.goto("/log");
    // A day back and another AO than today's post, so the tap is free to log.
    await page.getByLabel("Day").selectOption(addDays(localToday(BEHIND), -11));
    await page.getByLabel(/^AO/).selectOption({ label: "Fake AO South" });
    await mainButton(page).click();
    const notice = loggedNotice(page);
    await expect(notice).toContainText(`You reached ${ahead.tier}.`);
    // A decorative icon in the same status region.
    await expect(notice.locator("svg[aria-hidden='true']").first()).toBeVisible();
    await undoLogged(page);
    // Back below the line: logging again crosses it again.
    await mainButton(page).click();
    await expect(loggedNotice(page)).toContainText(`You reached ${ahead.tier}.`);
    await undoLogged(page);
  });
});

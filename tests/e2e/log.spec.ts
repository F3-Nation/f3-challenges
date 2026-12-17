import { addDays, localToday } from "@/app/lib/dates";
import { AHEAD, BEHIND, clearOfTurn, DAY, ledgerRows, MAIN, setZone } from "./db";
import { comeBackToFront, expect, signIn, test } from "./fixtures";

// Each test's dates are read after this, so none of them crosses 12:00 UTC.
test.beforeEach(async ({ page }) => {
  await clearOfTurn();
  await setZone(MAIN, BEHIND);
  await signIn(page, process.env.E2E_TOKEN_MAIN);
});

const updating = (page: import("@playwright/test").Page) => page.getByText("Updating to today");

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
  await page.getByRole("link", { name: "My page" }).click();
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

test("a new day found offline waits for the signal, then shows today", async ({ page, context }) => {
  const after = localToday(AHEAD);
  await page.clock.install();
  await page.goto("/log");

  await setZone(MAIN, AHEAD);
  await context.setOffline(true);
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

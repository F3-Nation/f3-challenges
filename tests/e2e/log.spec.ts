import { localToday } from "@/app/lib/dates";
import { AHEAD, BEHIND, DAY, MAIN, setZone } from "./db";
import { comeBackToFront, expect, signIn, test } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await setZone(MAIN, BEHIND);
  await signIn(page, process.env.E2E_TOKEN_MAIN);
});

test("a new day locks every log button until the new Today arrives", async ({ page }) => {
  const before = localToday(BEHIND);
  const after = localToday(AHEAD);
  await page.clock.install();
  await page.goto("/log");
  const dayPicker = page.getByLabel("Day");
  const logButtons = page.locator("form button");
  const secondF = page.getByRole("listitem").filter({ hasText: "2ndF event" }).getByRole("button", { name: "Log" });
  await expect(dayPicker).toHaveValue(before);
  await expect(secondF).toBeEnabled();

  // The server's date turns, and the refresh is held back like slow signal.
  await setZone(MAIN, AHEAD);
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route(
    (url) => url.pathname === "/log",
    async (route) => {
      const h = route.request().headers();
      if (h.rsc && !h["next-router-prefetch"]) await held;
      await route.continue();
    },
  );
  await page.clock.setSystemTime(Date.now() + DAY);
  await comeBackToFront(page);

  await expect(secondF).toBeDisabled();
  expect(await logButtons.count()).toBeGreaterThan(1);
  for (const button of await logButtons.all()) await expect(button).toBeDisabled();
  await expect(page.getByText("Updating to today")).toBeVisible();
  await expect(dayPicker).toHaveValue(before);

  release();
  await expect(dayPicker).toHaveValue(after);
  await expect(dayPicker.locator("option:checked")).toHaveText(/^Today/);
  await expect(page.getByText("Updating to today")).toBeHidden();
  await expect(secondF).toBeEnabled();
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

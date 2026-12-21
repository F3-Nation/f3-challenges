import { clearOfTurn } from "./db";
import { expect, signIn, test } from "./fixtures";

// A laptop screen: the pages use the width instead of one phone column.
test.use({ viewport: { width: 1280, height: 800 } });

test.beforeEach(async ({ page }) => {
  await clearOfTurn();
  await signIn(page, process.env.E2E_TOKEN_MAIN);
});

const noSidewaysScroll = async (page: import("@playwright/test").Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);

test("on a wide screen /log puts the log button beside the Also log list, and it logs", async ({ page }) => {
  await page.goto("/log");
  const main = page.locator("[data-main-action]");
  await expect(main).toBeVisible();
  const button = (await main.boundingBox())!;
  const heading = (await page.getByRole("heading", { name: "Also log" }).boundingBox())!;
  // Side by side: the list starts right of the button, not below it.
  expect(heading.x).toBeGreaterThan(button.x + button.width);
  await noSidewaysScroll(page);

  await page.getByLabel("AO").selectOption({ index: 1 });
  await main.click();
  const logged = page.getByRole("status").filter({ hasText: /^Logged:/ });
  await expect(logged).toBeVisible();
  await logged.getByRole("button").click();
  await expect(page.getByText(/^Undone\./)).toBeVisible();
});

for (const path of ["/me", "/scorecard"]) {
  test(`on a wide screen ${path} is wider than a phone column with no sideways scroll`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect((await page.locator("main").boundingBox())!.width).toBeGreaterThan(900);
    await noSidewaysScroll(page);
  });
}

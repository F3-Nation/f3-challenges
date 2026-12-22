import type { Page } from "@playwright/test";
import { clearOfTurn } from "./db";
import { expect, signIn, test } from "./fixtures";

// A laptop screen: the pages use the width instead of one phone column.
test.use({ viewport: { width: 1280, height: 800 } });

test.beforeEach(async ({ page }) => {
  await clearOfTurn();
  await signIn(page, process.env.E2E_TOKEN_MAIN);
});

const noSidewaysScroll = async (page: Page) => {
  const { scrollWidth, clientWidth } = await page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement;
    return { scrollWidth, clientWidth };
  });
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
};

test("on a wide screen /log puts the log button beside the Also log list, and it logs", async ({ page }) => {
  await page.goto("/log");
  const main = page.locator("[data-main-action]");
  await expect(main).toBeVisible();
  const button = (await main.boundingBox())!;
  const heading = (await page.getByRole("heading", { name: "Also log" }).boundingBox())!;
  // Side by side: the list starts right of the button, not below it.
  expect(heading.x).toBeGreaterThan(button.x + button.width);
  await noSidewaysScroll(page);

  await page.getByRole("combobox", { name: "AO" }).selectOption({ index: 1 });
  await main.click();
  const logged = page.getByRole("status").filter({ hasText: /^Logged:/ });
  await expect(logged).toBeVisible();
  await logged.getByRole("button").click();
  await expect(page.getByText(/^Undone\./)).toBeVisible();
});

test("in a short window the /log column scrolls to its log button, and the notice stays in view", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 500 });
  await page.goto("/log");
  await page.getByRole("combobox", { name: "AO" }).selectOption({ index: 1 });
  const main = page.locator("[data-main-action]");
  await main.click();
  const logged = page.getByRole("status").filter({ hasText: /^Logged:/ });
  await expect(logged).toBeVisible();

  // Far enough down that the column is stuck, then a wheel turn over the column.
  await page.evaluate(() => window.scrollTo(0, 400));
  await expect(main).not.toBeInViewport({ ratio: 1 });
  await page.getByLabel("Day").hover();
  await page.mouse.wheel(0, 300);
  await expect(main).toBeInViewport({ ratio: 1 });
  await expect(logged).toBeInViewport({ ratio: 1 });
  await logged.getByRole("button").click();
  await expect(page.getByText(/^Undone\./)).toBeVisible();
});

for (const [path, left, right] of [
  ["/me", "Your total", "Your history"],
  ["/scorecard", "Every day lines", "Specials"],
]) {
  test(`on a wide screen ${path} has two columns and no sideways scroll`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect((await page.locator("main").boundingBox())!.width).toBeGreaterThan(900);
    const box = async (text: string) => {
      const mark = page.getByRole("heading", { name: text }).or(page.getByRole("region", { name: text }));
      return (await mark.boundingBox())!;
    };
    const first = await box(left);
    expect((await box(right)).x).toBeGreaterThan(first.x + first.width);
    await noSidewaysScroll(page);
  });
}

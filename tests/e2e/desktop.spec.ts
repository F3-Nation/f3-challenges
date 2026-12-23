import type { Page } from "@playwright/test";
import { localToday } from "@/app/lib/dates";
import { BEHIND, clearOfTurn, lastRow, MAIN, setZone } from "./db";
import { expect, signIn, test } from "./fixtures";
import { mainButton, pickAo, tapMain, undoMain } from "./log-page";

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

test("on a wide screen /log puts the log button beside the Also today list, and it logs", async ({ page }) => {
  await setZone(MAIN, BEHIND);
  await page.goto("/log");
  const main = mainButton(page);
  await expect(main).toBeVisible();
  const button = (await main.boundingBox())!;
  const heading = (await page.getByRole("heading", { name: "Also today" }).boundingBox())!;
  // Side by side: the list starts right of the button, not below it.
  expect(heading.x).toBeGreaterThan(button.x + button.width);
  await noSidewaysScroll(page);

  await pickAo(page, "Fake AO South");
  await tapMain(page);
  expect(await lastRow(MAIN)).toEqual({ day: localToday(BEHIND), aoId: "fake-ao-2", kind: "credit" });
  await undoMain(page);
});

for (const [path, left, right] of [
  ["/me", "Season so far", "Your history"],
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

test("in a short window /me and /log are reached by scrolling the page, and no column scrolls by itself", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  for (const path of ["/me", "/log"]) {
    await page.goto(path);
    await expect(page.getByRole("region", { name: "Your total" })).toBeVisible();
    for (const summary of await page.locator("main summary").all()) await summary.click();
    const scrollers = await page.locator("main").evaluate((main) =>
      [...main.querySelectorAll("*")]
        .filter((el) => /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight)
        .map((el) => el.outerHTML.slice(0, 120)),
    );
    expect(scrollers, path).toEqual([]);
    // The bottom of each column comes into view with the page's own scroll.
    for (const last of await page.locator("main button:visible, main a:visible").all()) {
      await last.evaluate((el) => el.scrollIntoView({ block: "end" }));
      await expect(last).toBeInViewport({ ratio: 1 });
    }
  }
});

import type { Page } from "@playwright/test";
import { localToday } from "@/app/lib/dates";
import { addOrganizer, BEHIND, clearOfTurn, lastRow, MAIN, setZone } from "./db";
import { expect, signIn, signInOrganizer, test } from "./fixtures";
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

test("on a wide screen the organizer pages use two columns, and only the words of a choice pick it", async ({ page }, testInfo) => {
  // An address of this test's own: sign-in codes are limited for each one.
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": `203.0.113.${testInfo.project.name === "chromium" ? 21 : 22}` });
  await addOrganizer(MAIN, "organizer@example.com");
  await signInOrganizer(page, "organizer@example.com");

  for (const [path, left, right] of [
    ["/organizer", page.getByRole("heading", { name: "Needs attention" }), page.getByRole("link", { name: "Add PAX" })],
    ["/organizer/specials", page.getByRole("region", { name: "Live" }), page.getByRole("region", { name: "Hidden" })],
    ["/organizer/pax/fake-pax-2", page.getByRole("button", { name: /^Correct points/ }), page.getByRole("region", { name: "History" })],
    ["/organizer/attendance", page.getByRole("heading", { name: "Key test" }), page.getByRole("heading", { name: "Link PAX" })],
  ] as const) {
    await page.goto(path);
    await expect(left).toBeVisible();
    const first = (await left.boundingBox())!;
    expect((await right.boundingBox())!.x, path).toBeGreaterThanOrEqual(first.x + first.width);
    await noSidewaysScroll(page);
  }

  await page.goto("/organizer/specials/new");
  const oneTap = page.getByRole("radio", { name: "One tap" });
  const addUp = page.getByRole("radio", { name: "Add up to a target" });
  await addUp.check();
  await page.getByLabel(/^Counted in/).fill("burpees");
  await page.getByLabel(/^Target in/).fill("3100");
  await page.getByLabel("Points when the target is reached").fill("10");
  const preview = page.getByTestId("preview-line");
  await expect(preview).toContainText("0 of 3,100 burpees, 10 points");
  // An empty bar looks like a scroll bar, so at zero it is not drawn.
  await expect(preview.locator("div[aria-hidden].rounded-full")).toBeHidden();

  // The space beside the words, level with them, changes nothing.
  const box = (await page.getByRole("group", { name: "How PAX log it" }).boundingBox())!;
  const row = (await oneTap.boundingBox())!;
  await page.mouse.click(box.x + box.width - 40, row.y + row.height / 2);
  await expect(addUp).toBeChecked();
  await page.getByText("One tap", { exact: true }).click();
  await expect(oneTap).toBeChecked();
});

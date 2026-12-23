import { addDays, localToday } from "@/app/lib/dates";
import { DEFAULT_COPY } from "@/app/lib/site-copy";
import { AHEAD, BEHIND, clearOfTurn, OPENS, opensTomorrowBehind, setZone } from "./db";
import { expect, test } from "./fixtures";

test.use({ database: OPENS, publishedCopy: JSON.stringify({ version: 1, home: { headline: "Published headline" } }) });

test("the front page changes on the season's first day", async ({ page }) => {
  await clearOfTurn();
  await opensTomorrowBehind(OPENS, addDays(localToday(BEHIND), 1));
  await setZone(OPENS, BEHIND);
  await page.goto("/");
  await expect(page.getByText("Published headline")).toBeVisible();
  await expect(page.getByText(DEFAULT_COPY.home.footnote)).toBeVisible();

  await setZone(OPENS, AHEAD);
  await page.reload();
  await expect(page.getByText("PAX: open your personal link to log.")).toBeVisible();
  await expect(page.getByText("Published headline")).toHaveCount(0);
});

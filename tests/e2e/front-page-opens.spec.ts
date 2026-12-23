import { addDays, localToday } from "@/app/lib/dates";
import { DEFAULT_COPY } from "@/app/lib/site-copy";
import { AHEAD, BEHIND, clearOfTurn, OPENS, opensTomorrowBehind, run, setZone } from "./db";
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

test("after the season, the front page and its Scorecard link are about the same season", async ({ page }) => {
  const [was] = await run<{ name: string; starts_on: string; ends_on: string }>(
    OPENS,
    "select name, starts_on::text, ends_on::text from season",
  );
  const dates = (from: string, to: string) => run(OPENS, "update season set starts_on = $1, ends_on = $2", [from, to]);
  const today = localToday(BEHIND);
  try {
    await dates(addDays(today, -90), addDays(today, -30));
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`${was.name} has ended.`);
    await page.getByRole("link", { name: "Scorecard" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`${was.name} scorecard`);
  } finally {
    await dates(was.starts_on, was.ends_on);
  }
});

import { DEFAULT_COPY } from "@/app/lib/site-copy";
import { expect, signIn, test } from "./fixtures";

const PUBLISHED = {
  version: 1,
  home: { headline: "Published headline" },
  log: { otherLines: "Published lines" },
  me: { history: "Published history", goal: "Published goal", awards: "Published awards", restDays: "Published rest days" },
  scorecard: { intro: "Published intro", podium: "Published podium" },
};

test.use({ publishedCopy: JSON.stringify(PUBLISHED) });

test("published copy shows on every page, with the code's text for the rest", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Published headline")).toBeVisible();
  await expect(page.getByText(DEFAULT_COPY.home.footnote)).toBeVisible();

  await page.goto("/scorecard");
  await expect(page.getByText("Published intro")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Published podium" })).toBeVisible();

  await signIn(page, process.env.E2E_TOKEN_MAIN);
  await expect(page.getByRole("heading", { name: "Published lines" })).toBeVisible();
  await page.goto("/me");
  await expect(page.getByRole("heading", { name: "Published history" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Published goal" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Published awards" })).toBeVisible();
  await expect(page.getByText("Published rest days")).toBeVisible();
});

import { signInLink } from "@/app/lib/sign-in-link";
import { addOrganizer, AWARDS } from "./db";
import { askForCode, expect, test } from "./fixtures";

test.use({ database: AWARDS });

const EMAIL = "organizer@example.com";

test.beforeEach(async ({ page }, testInfo) => {
  // Codes are limited per address, so each browser asks from its own.
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": `203.0.113.${testInfo.project.name === "chromium" ? 41 : 42}` });
  await addOrganizer(AWARDS, EMAIL);
});

test("the emailed link fills in the address and code, and signs in with one tap", async ({ page, baseURL }) => {
  const code = await askForCode(page, EMAIL);
  // Opened in the tab that asked for it, which only changes the hash.
  await page.goto(signInLink(baseURL!, EMAIL, code));
  await expect(page.getByText(`Signing in as ${EMAIL}.`)).toBeVisible();
  await expect(page.getByLabel("Code")).toHaveValue(code);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL("**/organizer");
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();

  // The code works once.
  await page.context().clearCookies();
  await page.goto("about:blank");
  await page.goto(signInLink(baseURL!, EMAIL, code));
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "That code did not work." })).toBeVisible();
});

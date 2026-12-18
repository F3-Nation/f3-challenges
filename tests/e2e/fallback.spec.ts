import { DOWN, drop, rebuild } from "./db";
import { expect, test } from "./fixtures";

// The server starts on a database that is not there yet, so every page that
// reads it fails, as when the database is down.
test.use({ database: DOWN });
test.afterAll(() => drop(DOWN));

test("Try again on the fallback page shows the page once the database is back", async ({ page }) => {
  await drop(DOWN);
  await page.goto("/p/fake-retry-token");
  const down = page.getByRole("heading", { name: "Logging is down. Nothing you already logged is lost." });
  await expect(down).toBeVisible();

  await rebuild(DOWN);
  // No reload: the installed app has no reload button, so the tap must fetch the page.
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
  await expect(down).toHaveCount(0);
});

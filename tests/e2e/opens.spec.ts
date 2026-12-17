import { addDays, localToday } from "@/app/lib/dates";
import { longDay } from "@/app/lib/log-lines";
import { AHEAD, BEHIND, clearOfTurn, DAY, OPENS, opensTomorrowBehind, setZone } from "./db";
import { comeBackToFront, expect, signIn, test } from "./fixtures";

test.use({ database: OPENS });

test("the Opens screen turns into the log form on opening morning", async ({ page }) => {
  // The opening day is set from the clock now, not when the run started.
  await clearOfTurn();
  const opens = addDays(localToday(BEHIND), 1);
  await opensTomorrowBehind(OPENS, opens);
  await setZone(OPENS, BEHIND);
  await page.clock.install();
  await signIn(page, process.env.E2E_TOKEN_OPENS);
  await expect(page.getByRole("heading", { name: `Opens ${longDay(opens)}` })).toBeVisible();

  await setZone(OPENS, AHEAD);
  await page.clock.setSystemTime(Date.now() + DAY);
  await comeBackToFront(page);

  await expect(page.getByRole("button", { name: /I was there/ })).toBeVisible();
  await expect(page.getByLabel("Day")).toHaveValue(opens);
});

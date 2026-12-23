import { addDays, localToday } from "@/app/lib/dates";
import { longDay } from "@/app/lib/log-lines";
import { SEEN } from "@/app/lib/privacy";
import { addOutpost, AHEAD, BEHIND, clearOfTurn, DAY, lastRow, ledgerRows, OPENS, OUTPOST_AO, opensTomorrowBehind, setZone } from "./db";
import { comeBackToFront, expect, signIn, test } from "./fixtures";
import { dayBox, mainButton, pickAo, row, sheet, tapMain, undoMain } from "./log-page";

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

  await expect(dayBox(page)).toHaveValue(opens);
  // The phone's clock back in step with the server's, so a tap is not taken for a new day.
  await page.clock.setSystemTime(Date.now());
  // Nothing is logged yet: no AO is chosen for them, and they are told who sees what.
  await expect(mainButton(page)).toContainText("Pick your AO");
  await expect(page.getByText(SEEN)).toBeVisible();

  // Both the button and a line that needs an AO ask for one first, and write nothing.
  const rows = await ledgerRows(OPENS);
  for (const opener of [mainButton(page), row(page, "Q a beatdown").getByRole("button", { name: "Log Q a beatdown, 2 points" })]) {
    await opener.click();
    await expect(sheet(page)).toBeVisible();
    await sheet(page).getByRole("button", { name: "Close" }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(opener).toBeFocused();
  }
  // Picking an AO from the line leaves the focus on it, and on the main button when an Outpost takes the line away.
  await addOutpost(OPENS);
  await page.reload();
  for (const [name, focused] of [
    ["Fake AO North", row(page, "Q a beatdown")],
    [OUTPOST_AO.name, mainButton(page)],
  ] as const) {
    await row(page, "Q a beatdown").getByRole("button", { name: "Log Q a beatdown, 2 points" }).click();
    await sheet(page).getByRole("button", { name: new RegExp(`^${name}`) }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(focused).toBeFocused();
    await page.reload();
  }
  expect(await ledgerRows(OPENS)).toBe(rows);

  await pickAo(page, "Fake AO North");
  await tapMain(page);
  expect(await lastRow(OPENS)).toEqual({ day: opens, aoId: "fake-ao-1", kind: "credit" });
  await expect(page.getByText(SEEN)).toHaveCount(0);
  // The other browser runs this next, on the same database.
  await undoMain(page);
});

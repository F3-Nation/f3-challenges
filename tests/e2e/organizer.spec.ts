import { CENTRAL, localToday } from "@/app/lib/dates";
import { addOrganizer, MAIN } from "./db";
import { expect, signInOrganizer, test } from "./fixtures";

// One test, so each browser asks for one sign-in code: the server allows 3 a minute.
test("organizer forms keep what was typed when a save is refused, a correction can take points away, and the attendance sync switches to shadow", async ({ page }) => {
  await addOrganizer(MAIN, "organizer@example.com");
  await signInOrganizer(page, "organizer@example.com");
  const alert = (text: string) => page.getByRole("alert").filter({ hasText: text });

  // A refused paste keeps every name, and says which line is too long.
  const names = page.getByLabel("Names, one per line");
  const pasted = `Fake Kept Name\n${"y".repeat(61)}`;
  await names.fill(pasted);
  await page.getByRole("button", { name: "Add to roster" }).click();
  await expect(alert("The name on line 2 is too long.")).toBeVisible();
  await expect(names).toHaveValue(pasted);

  // A refused correction keeps the choice and the points. A saved one clears them.
  await page.goto("/organizer/pax/fake-pax-2");
  const summary = page.getByText(/^-?\d+ points in /);
  const before = Number((await summary.textContent())!.split(" ")[0]);
  const takeAway = page.getByLabel("Take points away");
  const points = page.getByLabel("Points, from 1 to 50");
  await takeAway.check();
  await points.fill("5");
  await page.getByRole("button", { name: "Save correction" }).click();
  await expect(alert("Add a reason.")).toBeVisible();
  await expect(points).toHaveValue("5");
  await expect(takeAway).toBeChecked();

  await page.locator("#adjust-note").fill("Fake recount");
  await page.getByRole("button", { name: "Save correction" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await expect(summary).toHaveText(new RegExp(`^${before - 5} points in `));
  await expect(points).toHaveValue("");
  await expect(takeAway).not.toBeChecked();

  // An AO name that differs only in letter case is refused, and stays typed.
  await page.goto("/organizer/aos");
  const aoName = page.locator("#name-new");
  await aoName.fill("fake ao NORTH");
  await page.getByRole("button", { name: "Add AO" }).click();
  await expect(alert("An AO with that name is already here.")).toBeVisible();
  await expect(aoName).toHaveValue("fake ao NORTH");

  // A Gauntlet box changed on any day but the 1st (Central) is refused, and
  // goes back to its saved state. On the 1st the change would save, so skip.
  if (!localToday(CENTRAL).endsWith("-01")) {
    const box = page.getByLabel("Counts for the Gauntlet").first();
    const saved = await box.isChecked();
    await box.setChecked(!saved);
    await page.getByRole("button", { name: "Save", exact: true }).first().click();
    await expect(alert("The Gauntlet list changes on the first of a month only")).toBeVisible();
    await expect(alert("Nothing was saved.")).toBeVisible();
    await expect(box).toBeChecked({ checked: saved });
  }

  // Times show in Central, not UTC.
  await page.goto("/organizer/activity");
  await expect(page.getByText(/By Fake Organizer, .+ C[DS]T\./).first()).toBeVisible();
  await expect(page.getByText("UTC")).toHaveCount(0);

  // The attendance page: no key in this build, so it says so, and the mode
  // switch moves between off and shadow. Both browsers share the database, so
  // it ends where it started.
  await page.goto("/organizer/attendance");
  await expect(page.getByText("No F3 Nation key is set yet.")).toBeVisible();
  const banner = page.getByRole("status").filter({ hasText: /^Attendance sync is off\.$|^No attendance sync has run yet/ });
  await expect(banner).toHaveText("Attendance sync is off.");
  const mode = page.getByLabel("Mode");
  expect((await mode.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await mode.selectOption("shadow");
  await page.getByRole("button", { name: "Save mode" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await expect(banner).toHaveText("No attendance sync has run yet. It runs once a day, about 8 pm Central, 9 pm in daylight time.");
  await page.getByRole("button", { name: "Run key test" }).click();
  await expect(alert("No F3 Nation key is set yet.")).toBeVisible();
  await mode.selectOption("off");
  await page.getByRole("button", { name: "Save mode" }).click();
  await expect(banner).toHaveText("Attendance sync is off.");
});

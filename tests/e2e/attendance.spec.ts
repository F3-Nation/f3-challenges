import { addOrganizer, F3, run } from "./db";
import { expect, LONG_F3_NAME, signInOrganizer, test } from "./fixtures";

// This file's server has a made-up F3 key and reads a fake F3 Nation API on
// this machine (fixtures.ts), on its own database, so linking here touches no
// other test. Both browsers share the database, so the test ends where it started.
test.use({ database: F3, fakeF3: true });

const fingerprint = "0".repeat(64);

test.afterEach(async () => {
  await run(F3, "update pax set f3_user_id = null");
  await run(F3, "delete from attendance_hold");
});

test("an organizer finds F3 names, links one, unlinks it, and accepts held removals once", async ({ page }) => {
  await addOrganizer(F3, "organizer@example.com");
  await signInOrganizer(page, "organizer@example.com");
  await page.goto("/organizer/attendance");
  await expect(page.getByText("No F3 Nation key is set yet.")).toHaveCount(0);

  // Find lists every unlinked F3 name at the fixtures' workouts. Nothing links yet.
  await page.getByRole("button", { name: "Find F3 names" }).click();
  await expect(page.getByRole("status").filter({ hasText: "5 F3 names are not linked." })).toBeVisible();
  const found = page.getByRole("list", { name: "F3 names not linked" });
  await expect(found.getByRole("listitem")).toHaveCount(5);
  await expect(found.getByText("(F3 user 730005, 1 workout)")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Linked (0)" })).toBeVisible();

  // A long name with no spaces wraps inside the card, and its button stays a 44 px target.
  const longLink = page.getByRole("button", { name: `Link ${LONG_F3_NAME}` });
  await expect(longLink).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const box = (await longLink.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.x + box.width).toBeLessThanOrEqual(390);

  // Link sends the server action: no reload, "Saved." in the card, and the name under Linked.
  const alpha = found.getByRole("listitem").filter({ hasText: "Fake Alpha (F3 user 730001" });
  await expect(alpha.getByLabel("Roster name for Fake Alpha")).toHaveValue("fake-pax-1");
  await alpha.getByRole("button", { name: "Link Fake Alpha" }).click();
  await expect(alpha.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  await expect(page.getByRole("heading", { name: "Linked (1)" })).toBeVisible();
  const linked = page.getByRole("listitem").filter({ hasText: "F3 user 730001" }).filter({ hasNotText: "Roster name" });
  await expect(linked).toContainText("Fake Alpha");

  // Unlink asks first, then says so where the keyboard focus lands.
  page.once("dialog", (d) => void d.accept());
  await linked.getByRole("button", { name: "Unlink Fake Alpha" }).click();
  const unlinked = page.getByRole("status").filter({ hasText: "Unlinked Fake Alpha." });
  await expect(unlinked).toBeVisible();
  await expect(unlinked).toBeFocused();
  await expect(page.getByRole("heading", { name: "Linked (0)" })).toBeVisible();
  await expect(page.getByText("No PAX is linked yet.")).toBeVisible();

  // Removals the sync held: listed by AO and day, accepted once, and the page says so.
  await run(
    F3,
    `insert into attendance_hold (fingerprint, rows, workouts) values ($1, 12, $2)`,
    [fingerprint, JSON.stringify([{ aoName: "Fake AO North", day: "2033-02-10", rows: 12 }])],
  );
  await page.reload();
  await expect(page.getByRole("heading", { name: "Removals waiting" })).toBeVisible();
  await expect(page.getByText("Fake AO North, Thu, Feb 10: 12 rows")).toBeVisible();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Accept these removals" }).click();
  const accepted = page.getByRole("status").filter({ hasText: "Accepted. The next daily run removes exactly these rows, once." });
  await expect(accepted).toBeVisible();
  await expect(accepted).toBeFocused();
  await expect(page.getByRole("button", { name: "Accept these removals" })).toHaveCount(0);
});

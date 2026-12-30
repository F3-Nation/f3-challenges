import { addDays, localToday } from "@/app/lib/dates";
import { addOrganizer, BEHIND, clearOfTurn, MAIN, run, setZone } from "./db";
import { expect, signIn, signInOrganizer, test } from "./fixtures";
import { openFold, pickDay, row, sheet } from "./log-page";

test("an organizer turns on weights for a one-tap special, and a PAX tracks theirs, reaches the goal and fixes a typo", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  // The two browsers share one database, so each makes its own special.
  const name = `Fake ${testInfo.project.name} lose or gain`;
  await clearOfTurn();
  await setZone(MAIN, BEHIND);
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": `203.0.113.${testInfo.project.name === "chromium" ? 31 : 32}` });
  await addOrganizer(MAIN, "organizer@example.com");
  await signInOrganizer(page, "organizer@example.com");

  // Made as a plain one-tap special first. Weights come with a later edit.
  await page.goto("/organizer/specials/new");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("What PAX read").fill("In 3 months.");
  await page.getByLabel("Points", { exact: true }).fill("10");
  await page.getByRole("radio", { name: "Live" }).check();
  await page.locator("summary", { hasText: "More options" }).click();
  const loss = page.getByLabel("Pounds to lose, if PAX can track their weight");
  await expect(loss).toHaveCount(0);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("region", { name: "Live" }).getByRole("link", { name: new RegExp(name) }).click();
  await page.locator("summary", { hasText: "More options" }).click();
  await loss.fill("10");
  const preview = page.getByRole("region", { name: "PAX will see" });
  await expect(preview).toContainText("Track weight");
  await expect(preview).toContainText("Mark done");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await run(MAIN, "select weight_loss from activity where name = $1", [name]))[0]).toEqual({ weight_loss: 10 });

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  const pax = await phone.newPage();
  await signIn(pax, process.env.E2E_TOKEN_MAIN);
  await openFold(pax, "Season goals");
  const line = row(pax, name);
  const track = line.getByRole("button", { name: `Track weight for ${name}` });
  const markDone = line.getByRole("button", { name: `Mark ${name} done, 10 points` });
  await expect(markDone).toBeVisible();

  // The seeded season is two weeks old, so the starting weight can change only today.
  await track.click();
  const panel = sheet(pax);
  await expect(panel).toContainText(
    "Only this page shows your weights, and anyone who opens your personal link can see them. Others can see that you finished, and that your weights earned the points.",
  );
  await expect(panel).toContainText("You can change it until the end of today. Then it is fixed.");
  const startBox = panel.getByLabel("Starting weight in pounds");
  const saveStart = panel.getByRole("button", { name: "Save starting weight" });
  for (const target of [track, startBox, saveStart]) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await startBox.fill("23");
  await saveStart.click();
  await expect(panel.getByRole("alert")).toHaveText("Enter a weight in pounds from 80 to 700, like 201 or 201.5.");
  await expect(startBox).toHaveValue("23");
  await startBox.fill("321.5");
  await saveStart.click();
  await expect(panel.getByRole("status")).toHaveText("Saved.");
  await expect(panel).toContainText("Start: 321.5 lbs");
  // Mistyped, and fixed the same day.
  const change = panel.getByRole("button", { name: "Change starting weight" });
  await change.click();
  await expect(startBox).toHaveValue("321.5");
  await expect(panel).toContainText("You can change it until the end of today. Then it is fixed.");
  await startBox.fill("231.5");
  await change.click();
  await expect(panel).toContainText("Start: 231.5 lbs");

  const box = panel.getByLabel(/^Weight for .+, in pounds$/);
  const save = panel.getByRole("button", { name: "Save weight" });
  await box.fill("127");
  await save.click();
  await expect(panel.getByRole("status")).toContainText("Goal reached, +10.");
  await expect(box).toHaveValue("");
  // Fixed the same day: the points go, and the list shows the right weight.
  await box.fill("227");
  await save.click();
  await expect(panel.getByRole("status")).toContainText("4.5 of 10 lbs lost. The goal is no longer reached, so its points were taken back (-10).");
  await expect(panel.getByRole("listitem")).toHaveText(/227 lbs/);
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(track).toBeFocused();
  await expect(line).toContainText("4.5 of 10 lbs lost.");
  await expect(markDone).toBeVisible();

  // Deleted, then the goal for real. The row says it is done and still opens the weights.
  await track.click();
  await panel.getByRole("button", { name: /^Delete the weight for / }).click();
  await expect(panel.getByRole("status")).toContainText("Deleted.");
  await expect(panel.getByRole("listitem")).toHaveCount(0);
  await box.fill("221.5");
  await save.click();
  await expect(panel.getByRole("status")).toContainText("Goal reached, +10.");
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(line).toContainText(/Done .+, \+10/);
  await expect(markDone).toHaveCount(0);

  // A day before the starting weight takes none.
  await pickDay(pax, addDays(localToday(BEHIND), -1));
  await track.click();
  await expect(panel).toContainText("Pick that day or a later one to add a weight.");
  await expect(box).toHaveCount(0);
  await panel.getByRole("button", { name: "Close" }).click();

  // The next day the starting weight is fixed.
  await run(MAIN, "update weigh_in set day = day - 1 where is_start and activity_id = (select id from activity where name = $1)", [name]);
  await pax.reload();
  await openFold(pax, "Season goals");
  await track.click();
  await expect(panel).toContainText("Start: 231.5 lbs");
  await expect(change).toHaveCount(0);
  await panel.getByRole("button", { name: "Close" }).click();

  // The organizer sees that it is done, and no weight.
  await page.goto("/organizer/pax/fake-pax-1");
  await expect(page.locator("main")).toContainText(name);
  await expect(page.locator("main")).not.toContainText(/231\.5|221\.5|lbs/);
  await phone.close();
});

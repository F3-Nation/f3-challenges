import { addOrganizer, BEHIND, clearOfTurn, MAIN, setZone } from "./db";
import { expect, signIn, signInOrganizer, test } from "./fixtures";

test("an organizer publishes a counter, and a PAX crosses its target, undoes below it, and crosses it again", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  // The two browsers share one database, so each makes its own counter.
  const name = `Fake ${testInfo.project.name} miles`;
  await clearOfTurn();
  await setZone(MAIN, BEHIND);

  // Sign-in codes are limited to 3 a minute for each address. A documentation
  // address of this browser's own keeps it apart from the other specs.
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": `203.0.113.${testInfo.project.name === "chromium" ? 9 : 10}` });
  await addOrganizer(MAIN, "organizer@example.com");
  await signInOrganizer(page, "organizer@example.com");

  // Make it: add up to 100 miles, 10 points.
  await page.goto("/organizer/specials");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("The rule, in one or two sentences").fill("Ruck or run, outside an AO.");
  await page.getByRole("radio", { name: "Add up to a target" }).check();
  await expect(page.getByLabel("Times it counts, from 1 to 20")).toHaveCount(0);
  await page.getByLabel("Counted in (a word like miles or merkins)").fill("miles");
  await page.getByLabel("Points when the target is reached, from 0 to 100").fill("10");
  const preview = page.getByRole("region", { name: "PAX will see" });
  await expect(preview).toContainText("10 points");
  await page.getByLabel("Target in miles, a whole number").fill("0");
  await page.getByRole("button", { name: "Create hidden special" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Enter a target, a whole number from 1 to 100000." })).toBeVisible();
  await page.getByLabel("Target in miles, a whole number").fill("100");
  await expect(preview).toContainText("10 points · Once you reach 100 miles");
  await expect(preview).toContainText("0 of 100 miles");
  await page.getByRole("button", { name: "Create hidden special" }).click();
  await page.getByRole("link", { name: "Open it to publish" }).click();
  await expect(page.locator("[data-kind]")).toHaveAttribute("data-kind", "counter");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.locator("[data-status]")).toHaveAttribute("data-status", "published");

  // The PAX logs amounts on their own phone.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  const pax = await phone.newPage();
  await signIn(pax, process.env.E2E_TOKEN_MAIN);
  const line = pax.getByRole("listitem").filter({ hasText: name });
  await expect(line).toContainText("10 points · Once you reach 100 miles");
  await expect(line).toContainText("0 of 100 miles");
  const box = line.getByLabel("Miles to add");
  const button = line.getByRole("button", { name: "Log" });
  for (const target of [box, button]) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  const logged = pax.getByRole("status").filter({ hasText: /^Logged:/ });
  // The total at the top of /log and /me.
  const shownTotal = pax.getByRole("region", { name: "Your total" }).locator("p").first();
  const totalIn = async (text: RegExp) => Number(text.exec((await logged.textContent()) ?? "")?.[1]);
  const addMiles = async (amount: string) => {
    await box.fill(amount);
    await button.click();
    await expect(logged).toContainText(`${amount} miles for`);
  };

  // A bad amount is refused and writes nothing.
  await box.fill("0");
  await button.click();
  await expect(pax.getByRole("alert").filter({ hasText: "Enter an amount above 0, like 3 or 2.5." })).toBeVisible();

  await addMiles("60");
  await expect(logged).toContainText("60 of 100 miles.");
  const before = await totalIn(/Total (-?\d+)\./);
  await expect(line).toContainText("60 of 100 miles");

  // Across the target: 10 points, once.
  await addMiles("50");
  await expect(logged).toContainText("+10.");
  await expect(logged).toContainText("110 of 100 miles. Target reached.");
  expect(await totalIn(/Total (-?\d+)\./)).toBe(before + 10);
  await addMiles("5");
  expect(await totalIn(/Total (-?\d+)\./)).toBe(before + 10);
  await expect(line).toContainText("115 of 100 miles. Target reached.");

  // Undo the 5, then the 50: below the target, the 10 points go with it.
  const undone = pax.getByRole("status").filter({ hasText: /^Undone\./ });
  await logged.getByRole("button", { name: "Undo" }).click();
  await expect(undone).toHaveText(`Undone. Total ${before + 10}.`);
  await pax.goto("/me");
  await expect(shownTotal).toHaveText(`${before + 10}points`);
  const fifty = pax.getByRole("listitem").filter({ hasText: new RegExp(`^${name}\\s*50 miles`) });
  await fifty.getByRole("button", { name: "Undo" }).click();
  await expect(fifty).toContainText("Undone by you");
  await expect(pax.getByRole("listitem").filter({ hasText: `${name}, target reached` })).toContainText("Undone by the system");
  await expect(shownTotal).toHaveText(`${before}points`);

  // Across it again.
  await pax.goto("/log");
  await expect(line).toContainText("60 of 100 miles");
  await addMiles("45");
  await expect(logged).toContainText("+10.");
  expect(await totalIn(/Total (-?\d+)\./)).toBe(before + 10);
  await phone.close();
});

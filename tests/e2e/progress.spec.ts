import { localToday } from "@/app/lib/dates";
import { shortDay } from "@/app/lib/log-lines";
import { addOrganizer, addPlaceholder, BEHIND, clearOfTurn, lastRow, MAIN, setZone } from "./db";
import { expect, signIn, signInOrganizer, test } from "./fixtures";
import { openFold, said, sheet } from "./log-page";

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
  await page.getByRole("link", { name: "New special" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("What PAX read").fill("Ruck or run, outside an AO.");
  await page.getByRole("radio", { name: "Add up to a target" }).check();
  await expect(page.getByLabel("Times", { exact: true })).toHaveCount(0);
  await page.getByLabel("Counted in (a word like miles or merkins)").fill("miles");
  await page.getByLabel("Points when the target is reached").fill("10");
  const preview = page.getByRole("region", { name: "PAX will see" });
  await expect(preview).toContainText("10 points");
  await page.getByLabel("Target in miles, a whole number").fill("0");
  await page.getByRole("radio", { name: "Live" }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Enter a target, a whole number from 1 to 100000." })).toBeVisible();
  await page.getByLabel("Target in miles, a whole number").fill("100");
  await expect(preview).toContainText("0 of 100 miles, 10 points. Ends ");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("region", { name: "Live" }).getByRole("link", { name: new RegExp(name) }).click();
  await expect(page.locator("[data-kind]")).toHaveAttribute("data-kind", "counter");
  await expect(page.locator("[data-status]")).toHaveAttribute("data-status", "published");

  // The PAX logs amounts on their own phone.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  const pax = await phone.newPage();
  await signIn(pax, process.env.E2E_TOKEN_MAIN);
  const line = pax.getByRole("listitem").filter({ hasText: name });
  await openFold(pax, "Season goals");
  await expect(line).toContainText("0 of 100 miles, 10 points. Ends ");
  const add = line.getByRole("button", { name: `Add miles to ${name}` });
  const box = sheet(pax).getByLabel("Miles to add");
  const button = sheet(pax).getByRole("button", { name: /^Add miles/ });
  await add.click();
  for (const target of [add, box, button]) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await sheet(pax).getByRole("button", { name: "Close" }).click();
  await expect(add).toBeFocused();

  const logged = said(pax);
  // The total at the top of /log and /me.
  const shownTotal = pax.getByRole("region", { name: "Your total" }).locator("p").first();
  const total = async () => Number(/(-?\d+) points?\.$/.exec((await logged.textContent()) ?? "")?.[1]);
  const today = localToday(BEHIND);
  const addMiles = async (amount: string) => {
    await add.click();
    await box.fill(amount);
    // The read-out empties at the tap, so the same words twice in a row are heard twice.
    const emptied = await pax.locator("main p.sr-only[role=status]").evaluateHandle((el) => {
      const seen = { empty: el.textContent === "" };
      new MutationObserver(() => (seen.empty ||= el.textContent === "")).observe(el, { childList: true, characterData: true, subtree: true });
      return seen;
    });
    await button.click();
    await expect(logged).toContainText(`, ${amount} miles`);
    expect(await emptied.evaluate((seen) => seen.empty)).toBe(true);
    await expect(sheet(pax)).toHaveCount(0);
    expect((await lastRow(MAIN)).day).toBe(today);
  };

  // A bad amount is refused and writes nothing.
  await add.click();
  await box.fill("0");
  await button.click();
  await expect(sheet(pax).getByRole("alert")).toHaveText("Enter an amount above 0, like 3 or 2.5.");
  await expect(box).toHaveValue("0");
  await sheet(pax).getByRole("button", { name: "Close" }).click();

  await addMiles("60");
  await expect(line).toContainText("60 of 100 miles");
  const before = await total();

  // Across the target: 10 points, once.
  await addMiles("50");
  await expect(logged).toContainText("10 points.");
  await expect(line).toContainText("110 of 100 miles. Target reached.");
  expect(await total()).toBe(before + 10);
  await addMiles("5");
  expect(await total()).toBe(before + 10);
  await expect(line).toContainText("115 of 100 miles. Target reached.");

  // Undo the 5, then the 50: below the target, the 10 points go with it.
  const undone = pax.getByRole("status").filter({ hasText: /^Undone: / });
  await pax.goto("/me");
  const five = pax.getByRole("listitem").filter({ hasText: name }).filter({ hasText: /(?<![\d.])5 miles/ });
  await five.getByRole("button", { name: "Undo" }).click();
  await expect(five).toHaveCount(0);
  await expect(undone).toHaveText(`Undone: ${name}, 5 miles, ${shortDay(localToday(BEHIND))}.`);
  await expect(shownTotal).toHaveText(`${before + 10} points`);
  const fifty = pax.getByRole("listitem").filter({ hasText: name }).filter({ hasText: /(?<!\d)50 miles/ });
  // A tap within a second of an undo is taken for the same tap, landing again.
  await pax.waitForTimeout(1_100);
  await fifty.getByRole("button", { name: "Undo" }).click();
  // What the PAX undid leaves the list. The bonus it took along stays, with the reason.
  await expect(fifty).toHaveCount(0);
  await expect(undone).toHaveText(`Undone: ${name}, 50 miles, ${shortDay(localToday(BEHIND))}.`);
  await expect(pax.getByRole("heading", { name: "Your history" })).toBeFocused();
  await expect(pax.getByRole("listitem").filter({ hasText: `${name}, target reached` })).toContainText("Undone by the system");
  await expect(shownTotal).toHaveText(`${before} points`);

  // Across it again.
  await pax.goto("/log");
  await openFold(pax, "Season goals");
  await expect(line).toContainText("60 of 100 miles");
  await addMiles("45");
  await expect(logged).toContainText("10 points.");
  expect(await total()).toBe(before + 10);
  await phone.close();
});

test("a placeholder becomes a counter in one save, /log keeps a refused amount, and an organizer can log an amount", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  const name = `Fake ${testInfo.project.name} placeholder`;
  await clearOfTurn();
  await setZone(MAIN, BEHIND);
  const id = await addPlaceholder(MAIN, name);

  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": `203.0.113.${testInfo.project.name === "chromium" ? 11 : 12}` });
  await addOrganizer(MAIN, "organizer@example.com");
  await signInOrganizer(page, "organizer@example.com");
  const dialogs: string[] = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.accept();
  });

  // Its type, points and target are saved together, and it goes live.
  await page.goto(`/organizer/specials/${id}`);
  await page.getByRole("radio", { name: "Add up to a target" }).check();
  await page.getByLabel("Counted in (a word like miles or merkins)").fill("merkins");
  // Back to one tap and again: what was typed is kept.
  await page.getByRole("radio", { name: "One tap" }).check();
  await expect(page.getByLabel("Target in merkins, a whole number")).toHaveCount(0);
  await page.getByRole("radio", { name: "Add up to a target" }).check();
  await expect(page.getByLabel("Counted in (a word like miles or merkins)")).toHaveValue("merkins");
  await page.getByLabel("Points when the target is reached").fill("10");
  await page.getByLabel("Target in merkins, a whole number").fill("1000");
  await page.getByRole("radio", { name: "Live" }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("[data-kind]")).toHaveAttribute("data-kind", "counter");
  await expect(page.locator("[data-status]")).toHaveAttribute("data-status", "published");
  await page.locator("summary", { hasText: "More options" }).click();
  await expect(page.getByText(/^10 points, once you reach 1,000 merkins, from /)).toBeVisible();
  // Retired on the same page that made it live: a Save after that leaves it retired.
  await page.getByRole("button", { name: "Retire" }).click();
  await expect(page.locator("[data-status]")).toHaveAttribute("data-status", "retired");
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST"),
    page.getByRole("button", { name: "Save", exact: true }).click(),
  ]);
  await expect(page.locator("[data-status]")).toHaveAttribute("data-status", "retired");
  await page.getByRole("button", { name: "Publish again" }).click();
  await expect(page.locator("[data-status]")).toHaveAttribute("data-status", "published");

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  const pax = await phone.newPage();
  await signIn(pax, process.env.E2E_TOKEN_MAIN);
  const line = pax.getByRole("listitem").filter({ hasText: name });
  await openFold(pax, "Season goals");
  const add = line.getByRole("button", { name: `Add merkins to ${name}` });
  const box = sheet(pax).getByLabel("Merkins to add");
  const button = sheet(pax).getByRole("button", { name: /^Add merkins/ });
  const logged = said(pax);

  // Refused, the amount stays to be fixed.
  await add.click();
  await box.fill("1001");
  await button.click();
  await expect(pax.getByRole("alert").filter({ hasText: "Enter at most 1,000 merkins at a time." })).toBeVisible();
  await expect(box).toHaveValue("1001");

  // ".5" is half, "1" is one merkin, and a save closes the sheet, which opens empty.
  await box.fill(".5");
  await button.click();
  await expect(logged).toContainText(`${name}, 0.5 merkins`);
  await expect(sheet(pax)).toHaveCount(0);
  await add.click();
  await expect(box).toHaveValue("");
  await expect(line).toContainText("0.5 of 1,000 merkins");
  await box.fill("1");
  await button.click();
  await expect(logged).toContainText(`${name}, 1 merkin.`);
  await add.click();
  await box.fill("999");
  await button.click();
  await expect(logged).toContainText("10 points.");
  await expect(line).toContainText("1,000.5 of 1,000 merkins. Target reached.");
  // After the target, more still adds.
  await add.click();
  await box.fill("5.");
  await button.click();
  await expect(logged).toContainText(`${name}, 5 merkins`);
  await expect(line).toContainText("1,005.5 of 1,000 merkins. Target reached.");
  expect((await lastRow(MAIN)).day).toBe(localToday(BEHIND));
  await phone.close();

  // Logged, the target can go up but not down from tomorrow. The editor says so before it asks to confirm.
  await page.goto(`/organizer/specials/${id}`);
  await page.getByLabel("Target in merkins, a whole number").fill("999");
  const asked = dialogs.length;
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: /That would lower the target on [A-Z][a-z]+ \d+\. Pick a target of at least 1,000 merkins\./ }),
  ).toBeVisible();
  expect(dialogs).toHaveLength(asked);

  // An organizer adds a forgotten amount for the PAX.
  await page.goto("/organizer/pax/fake-pax-1");
  await page.getByRole("button", { name: /^Log for them/ }).click();
  await page.getByLabel("What").selectOption({ label: `${name}, in merkins` });
  await page.getByLabel("Amount in merkins").fill("3");
  await page.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  expect((await lastRow(MAIN)).day).toBe(await page.locator("#log-day").inputValue());
  await expect(page.getByRole("listitem").filter({ hasText: `${name}, 3 merkins` }).first()).toContainText("By Fake Organizer");
  await expect(page.getByRole("listitem").filter({ hasText: `${name}, target reached` })).toContainText("+10");
});

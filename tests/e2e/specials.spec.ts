import type { Locator } from "@playwright/test";
import { addDays, localToday } from "@/app/lib/dates";
import { longDay } from "@/app/lib/log-lines";
import { addOrganizer, BEHIND, clearOfTurn, lastRow, MAIN, priceVersions, repriceElsewhere, retireSpecial, setZone } from "./db";
import { expect, expectRingClearsLabel, signIn, signInOrganizer, test } from "./fixtures";
import { openFold, sheet } from "./log-page";

// The seed leaves two hidden, unpriced placeholders. The two browsers share one
// database, so each takes its own: the second run would find the first one's gone.
const PLACEHOLDER = { chromium: "February special", webkit: "March special" } as const;

test("an organizer names, prices and publishes a placeholder with one form, PAX see it with no restart, and a price change from tomorrow leaves the total alone", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  const placeholder = PLACEHOLDER[testInfo.project.name as keyof typeof PLACEHOLDER];
  const name = `Fake ${testInfo.project.name} special`;
  await clearOfTurn();
  await setZone(MAIN, BEHIND);
  const today = localToday(BEHIND);
  const tomorrow = addDays(today, 1);

  // A PAX is signed in on their own phone before the special exists.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  const pax = await phone.newPage();
  await signIn(pax, process.env.E2E_TOKEN_MAIN);
  const line = pax.getByRole("listitem").filter({ hasText: name });
  await expect(line).toHaveCount(0);

  // Sign-in codes are limited to 3 a minute for each address, and organizer.spec
  // asks for one too. A documentation address of this browser's own keeps the two apart.
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": `203.0.113.${testInfo.project.name === "chromium" ? 7 : 8}` });
  await addOrganizer(MAIN, "organizer@example.com");
  await signInOrganizer(page, "organizer@example.com");
  const alert = (text: string) => page.getByRole("alert").filter({ hasText: text });
  const dialogs: string[] = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.accept();
  });
  const save = page.getByRole("button", { name: "Save", exact: true });
  const saved = page.getByRole("status").filter({ hasText: "Saved." });
  // "Saved." can be left from the save before, so wait for this one's answer.
  const saveAndWait = async () => {
    await Promise.all([page.waitForResponse((r) => r.request().method() === "POST"), save.click()]);
    await expect(saved).toBeVisible();
  };
  const more = page.locator("summary", { hasText: "More options" });
  const open = async (region: RegExp, link: string) => {
    await page.goto("/organizer/specials");
    await page.getByRole("region", { name: region }).getByRole("link", { name: new RegExp(link) }).click();
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  };

  // The placeholder is hidden and unpriced.
  await open(/^Hidden/, placeholder);
  await expect(page.locator("[data-status]")).toHaveAttribute("data-status", "draft");

  // Name it. The preview follows what is typed, before anything is saved.
  const preview = page.getByRole("region", { name: "PAX will see" });
  const nameBox = page.getByLabel("Name", { exact: true });
  const hintBox = page.getByLabel("What PAX read");
  const points = page.getByLabel("Points", { exact: true });
  await nameBox.fill(name);
  await hintBox.fill("Do the whole workout.");
  await expect(preview).toContainText(name);
  await expect(preview).toContainText("Do the whole workout.");
  await expect(preview).toContainText("No points yet");
  // With no points it has no Log button, as PAX see no line at all for it.
  const previewLine = preview.getByTestId("preview-line");
  await expect(previewLine.locator("button")).toHaveCount(0);

  // It cannot go live without points.
  await page.getByRole("radio", { name: "Live" }).check();
  await save.click();
  await expect(alert("Set points before it goes live.")).toBeVisible();
  await points.fill("101");
  await save.click();
  await expect(alert("Enter a whole number from 0 to 100.")).toBeVisible();
  await expect(nameBox).toHaveValue(name);

  // One Save names it, prices it and makes it live. It has no ledger row.
  await points.fill("5");
  await expect(preview).toContainText("5 points");
  await saveAndWait();
  await expect(page.locator("[data-status]")).toHaveAttribute("data-status", "published");
  // A live one has no way back to hidden.
  await expect(page.getByRole("radio", { name: "Hidden" })).toHaveCount(0);

  // The PAX reloads the page and sees it. The server was never restarted.
  // Once a season, so it is under Season goals.
  await pax.goto("/log");
  await openFold(pax, "Season goals");
  await expect(line).toBeVisible();
  await expect(line).toContainText("5 points");
  await expect(line).toContainText("Do the whole workout.");

  // The preview is the line PAX see: the same words and the same button,
  // which opens a note sheet when the line asks for one.
  const look = (button: Locator) =>
    button.evaluate((b) => {
      const c = getComputedStyle(b);
      return [c.backgroundColor, c.color, c.borderTopWidth, c.borderTopColor, c.borderRadius, c.fontWeight, c.paddingLeft, c.height].join(" ");
    });
  const sameAsLog = async () => {
    expect(await previewLine.innerText()).toBe(await line.innerText());
    expect(await look(previewLine.locator("button"))).toBe(await look(line.getByRole("button", { name: /^Mark / })));
  };
  await sameAsLog();
  await more.click();
  const noteBox = page.getByLabel("PAX must add a short note");
  for (const ticked of [true, false]) {
    await noteBox.setChecked(ticked);
    await saveAndWait();
    await pax.reload();
    await openFold(pax, "Season goals");
    const button = line.getByRole("button", { name: /^Mark / });
    if (ticked) {
      await button.click();
      await expect(sheet(pax).getByLabel("Note")).toBeVisible();
      await sheet(pax).getByRole("button", { name: "Close" }).click();
    } else await expect(button).not.toHaveAttribute("aria-haspopup");
    await sameAsLog();
  }

  await line.getByRole("button", { name: /^Mark / }).click();
  await expect(line.getByText(/^Done .+, \+5$/)).toBeVisible();
  expect(await lastRow(MAIN)).toMatchObject({ day: today, kind: "credit" });

  // The PAX's total, as an organizer reads it.
  const total = async () => {
    await page.goto("/organizer/pax/fake-pax-1");
    return Number((await page.getByText(/^-?\d+ points?[,.] /).textContent())!.split(" ")[0]);
  };
  const before = await total();

  // Now it has a row. Points that start today are refused, and tomorrow is offered.
  await open(/^Live/, name);
  await expect(page.getByText("This cannot change now that it has been logged.")).toBeVisible();
  await more.click();
  await expect(page.getByText(`the earliest start is tomorrow, ${longDay(tomorrow)}.`)).toBeVisible();
  const from = page.getByLabel("Points count from");
  await expect(from).toHaveValue(tomorrow);
  await points.fill("8");
  await expect(page.getByText("5 points today, 8 from tomorrow. Points already earned stay.")).toBeVisible();
  await from.fill(today);
  await save.click();
  await expect(alert("PAX have already logged this one, so new points can start tomorrow at the earliest.")).toBeVisible();

  await from.fill(tomorrow);
  await saveAndWait();
  await expect(page.getByText(`8 points, once this season, from ${longDay(tomorrow)}`)).toBeVisible();
  expect(dialogs).toEqual([]);

  // The total did not move, and the PAX still sees today's price.
  expect(await total()).toBe(before);
  await pax.reload();
  await openFold(pax, "Season goals");
  await expect(line.getByText(/^Done .+, \+5$/)).toBeVisible();

  // Retire it. It leaves the log page, and the points stay.
  await open(/^Live/, name);
  await more.click();
  await page.getByRole("button", { name: "Retire" }).click();
  await expect(page.locator("[data-status]")).toHaveAttribute("data-status", "retired");
  expect(dialogs).toEqual(["Hide this from the log page? Points already earned stay the same."]);
  await pax.reload();
  await openFold(pax, "Season goals");
  await expect(line).toHaveCount(0);
  expect(await total()).toBe(before);

  // It is in the folded list, and can be published again.
  await page.goto("/organizer/specials");
  const retired = page.locator("summary", { hasText: "Retired" });
  await expect(page.getByRole("link", { name: new RegExp(name) })).toBeHidden();
  await retired.click();
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await more.click();
  await page.getByRole("button", { name: "Publish again" }).click();
  await expect(page.locator("[data-status]")).toHaveAttribute("data-status", "published");
  await more.click();
  await phone.close();
});

test("a save sends only what was typed: a cleared date, an earlier first day, and prices set for later or by someone else", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  const name = `Fake ${testInfo.project.name} careful special`;
  await clearOfTurn();
  await setZone(MAIN, BEHIND);
  const today = localToday(BEHIND);
  const [sooner, opens, tomorrow, later] = [-6, -3, 1, 10].map((n) => addDays(today, n));

  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": `203.0.113.${testInfo.project.name === "chromium" ? 13 : 14}` });
  await addOrganizer(MAIN, "organizer@example.com");
  await signInOrganizer(page, "organizer@example.com");
  const alert = (text: string) => page.getByRole("alert").filter({ hasText: text });
  const save = page.getByRole("button", { name: "Save", exact: true });
  const saveAndWait = async () => {
    await Promise.all([page.waitForResponse((r) => r.request().method() === "POST"), save.click()]);
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  };
  const more = page.locator("summary", { hasText: "More options" });
  const nameBox = page.getByLabel("Name", { exact: true });
  const hint = page.getByLabel("What PAX read");
  const points = page.getByLabel("Points", { exact: true });
  const from = page.getByLabel("Points count from");
  const preview = page.getByRole("region", { name: "PAX will see" });

  // With no points, a limit would be lost, so the save asks for them.
  await page.goto("/organizer/specials/new");
  await nameBox.fill(name);
  await page.getByLabel("Opens").fill(opens);
  await more.click();
  for (const label of ["Opens", "Closes", "Times", "Per"]) await expectRingClearsLabel(page.getByLabel(label, { exact: true }));
  await page.getByLabel("Times").fill("3");
  await save.click();
  await expect(alert("Enter a whole number from 0 to 100.")).toBeVisible();
  await points.fill("5");

  // An emptied date keeps the page and what was typed, and is refused.
  await from.fill("");
  await expect(nameBox).toHaveValue(name);
  await save.click();
  await expect(alert("Pick a date.")).toBeVisible();

  // Points that start after it opens are pointed out, and the preview says when.
  await from.fill(today);
  await expect(page.getByText(`Points start ${longDay(today)}, so PAX cannot log a day before that.`)).toBeVisible();
  await expect(preview).toContainText(`Open from ${longDay(today)}.`);
  await from.fill(opens);
  await expect(page.getByText(/^Points start /)).toHaveCount(0);
  await save.click();
  await page.waitForURL("**/organizer/specials");
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await expect(nameBox).toHaveValue(name);
  const id = new URL(page.url()).pathname.split("/").at(-1)!;
  expect(await priceVersions(MAIN, id)).toEqual([`5 from ${opens}`]);

  // Moved to open sooner, it pays from that day.
  await page.getByLabel("Opens").fill(sooner);
  await page.getByRole("radio", { name: "Live" }).check();
  await saveAndWait();
  await expect(page.locator("[data-status]")).toHaveAttribute("data-status", "published");
  const first = [`5 from ${opens}`, `5 from ${sooner}`];
  expect(await priceVersions(MAIN, id)).toEqual(first);

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  const pax = await phone.newPage();
  await signIn(pax, process.env.E2E_TOKEN_MAIN);
  await openFold(pax, "Season goals");
  const line = pax.getByRole("listitem").filter({ hasText: name });
  await line.getByRole("button", { name: /^Mark / }).click();
  await expect(line).toContainText("1 of 3 logged");
  await phone.close();

  // A price set for later stays set for later when only the words change.
  await page.reload();
  await more.click();
  await from.fill(later);
  await points.fill("8");
  await saveAndWait();
  await expect(points).toHaveValue("5");
  await expect(page.getByText(`5 points today, 8 from ${longDay(later)}. Points already earned stay.`)).toBeVisible();
  await hint.fill("Bring a ruck.");
  await saveAndWait();
  const scheduled = [...first, `8 from ${later}`];
  expect(await priceVersions(MAIN, id)).toEqual(scheduled);

  // Another organizer's price is shown after a save, and is never undone by one.
  await repriceElsewhere(MAIN, id, 9, tomorrow);
  for (const words of ["Bring a friend.", "Bring a coupon."]) {
    await hint.fill(words);
    await saveAndWait();
  }
  await expect(points).toHaveValue("9");
  expect(await priceVersions(MAIN, id)).toEqual([...scheduled, `9 from ${tomorrow}`]);

  // On a computer the preview stays in sight at the end of the form.
  await page.setViewportSize({ width: 1280, height: 600 });
  await save.scrollIntoViewIfNeeded();
  await expect(preview).toBeInViewport({ ratio: 1 });
  await retireSpecial(MAIN, id);
});

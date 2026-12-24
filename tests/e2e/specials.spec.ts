import type { Locator } from "@playwright/test";
import { addDays, localToday } from "@/app/lib/dates";
import { longDay } from "@/app/lib/log-lines";
import { addOrganizer, BEHIND, clearOfTurn, lastRow, MAIN, setZone } from "./db";
import { expect, signIn, signInOrganizer, test } from "./fixtures";
import { openFold, sheet } from "./log-page";

// The seed leaves two hidden, unpriced placeholders. The two browsers share one
// database, so each takes its own: the second run would find the first one's gone.
const PLACEHOLDER = { chromium: "February special", webkit: "March special" } as const;

test("an organizer names, prices and publishes a placeholder, PAX see it with no restart, and a price change from tomorrow leaves the total alone", async ({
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
  const saved = (form: Locator) => form.getByRole("status").filter({ hasText: "Saved." });
  const alert = (text: string) => page.getByRole("alert").filter({ hasText: text });
  const dialogs: string[] = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.accept();
  });

  // The placeholder is hidden and unpriced, and cannot be published yet.
  await page.goto("/organizer/specials");
  const hidden = page.getByRole("region", { name: /^Hidden/ });
  await hidden.getByRole("link", { name: new RegExp(placeholder) }).click();
  await expect(page.locator("[data-status]")).toHaveAttribute("data-status", "draft");
  await expect(page.getByText("Set points below first.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Publish", exact: true })).toHaveCount(0);

  // Name it. The preview follows what is typed, before anything is saved.
  const preview = page.getByRole("region", { name: "PAX will see" });
  const words = page.locator("form").filter({ has: page.locator("#details-name") });
  await words.getByLabel("Name", { exact: true }).fill(name);
  await words.getByLabel("The rule, in one or two sentences").fill("Do the whole workout.");
  await expect(preview).toContainText(name);
  await expect(preview).toContainText("Do the whole workout.");
  // With no points it has no Log button, as PAX see no line at all for it.
  const previewLine = preview.getByTestId("preview-line");
  await expect(previewLine.locator("button")).toHaveCount(0);
  await words.getByRole("button", { name: "Save words and dates" }).click();
  await expect(saved(words)).toBeVisible();

  // Price it. It has no ledger row, so it may start on any day of the season.
  // The button says Set points until the first price is saved, so the form is found by its box.
  const price = page.locator("form").filter({ has: page.locator("#rule-points") });
  await price.getByLabel("Points, from 0 to 100").fill("");
  await price.getByRole("button", { name: "Set points" }).click();
  await expect(alert("Enter a whole number from 0 to 100.")).toBeVisible();
  // Refused before the notice: nothing was asked.
  expect(dialogs).toEqual([]);
  await price.getByLabel("Points, from 0 to 100").fill("101");
  await expect(preview).toContainText("No points yet");
  await expect(previewLine.locator("button")).toHaveCount(0);
  await price.getByLabel("Points, from 0 to 100").fill("5");
  await expect(preview).toContainText("5 points");
  await price.getByRole("button", { name: "Set points" }).click();
  await expect(saved(price)).toBeVisible();

  // Publish it.
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.locator("[data-status]")).toHaveAttribute("data-status", "published");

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
  const noteBox = words.getByLabel("PAX must add a short note");
  for (const ticked of [true, false]) {
    await noteBox.setChecked(ticked);
    // "Saved." is still there from the last save, so wait for this one's answer.
    await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST"),
      words.getByRole("button", { name: "Save words and dates" }).click(),
    ]);
    await expect(saved(words)).toBeVisible();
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
  await page.goto("/organizer/specials");
  await page.getByRole("region", { name: /^Live/ }).getByRole("link", { name: new RegExp(name) }).click();
  await expect(page.getByText(`the earliest start is tomorrow, ${longDay(tomorrow)}.`)).toBeVisible();
  const reprice = page.locator("form").filter({ has: page.locator("#rule-points") });
  await expect(reprice.getByLabel("Points count from")).toHaveValue(tomorrow);
  await reprice.getByLabel("Points, from 0 to 100").fill("8");
  await reprice.getByLabel("Points count from").fill(today);
  await reprice.getByRole("button", { name: "Save new points" }).click();
  await expect(alert("PAX have already logged this one, so new points can start tomorrow at the earliest.")).toBeVisible();

  // From tomorrow, it is saved, after a notice that says what it does.
  await reprice.getByLabel("Points count from").fill(tomorrow);
  const notice = `This changes points from ${longDay(tomorrow)} on. Points already earned stay the same.`;
  await expect(reprice.getByText(notice)).toBeVisible();
  await reprice.getByRole("button", { name: "Save new points" }).click();
  await expect(saved(reprice)).toBeVisible();
  expect(dialogs.at(-1)).toBe(notice);
  await expect(page.getByText(`8 points, once this season, from ${longDay(tomorrow)}`)).toBeVisible();

  // The total did not move, and the PAX still sees today's price.
  expect(await total()).toBe(before);
  await pax.reload();
  await openFold(pax, "Season goals");
  await expect(line.getByText(/^Done .+, \+5$/)).toBeVisible();

  // Retire it. It leaves the log page, and the points stay.
  await page.goto("/organizer/specials");
  await page.getByRole("region", { name: /^Live/ }).getByRole("link", { name: new RegExp(name) }).click();
  await page.getByRole("button", { name: "Retire" }).click();
  await expect(page.locator("[data-status]")).toHaveAttribute("data-status", "retired");
  await pax.reload();
  await openFold(pax, "Season goals");
  await expect(line).toHaveCount(0);
  expect(await total()).toBe(before);
  await phone.close();
});

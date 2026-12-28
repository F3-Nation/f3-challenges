import type { Page, Route } from "@playwright/test";
import { region } from "@/app/lib/region";
import { addDays, localToday, weekStart } from "@/app/lib/dates";
import { monthDay } from "@/app/lib/log-lines";
import { NOTE_SEEN, SEEN } from "@/app/lib/privacy";
import {
  addExpiredSpecial,
  addOutpost,
  AHEAD,
  BEHIND,
  clearOfTurn,
  DAY,
  lastPoints,
  lastRow,
  ledgerRows,
  MAIN,
  OUTPOST_AO,
  retireSpecial,
  run,
  setZone,
  tierJustAhead,
} from "./db";
import { comeBackToFront, expect, signIn, test } from "./fixtures";
import {
  aoRow,
  dayBefore,
  dayBox,
  mainButton,
  openFold,
  pickAo,
  pickDay,
  row,
  said,
  sheet,
  stripDay,
  tapMain,
  underUndo,
  undoMain,
  undoOnMe,
  when,
} from "./log-page";

// The seed gives Fake Alpha a post at Fake AO North today, so a test that taps
// the main button today picks another AO first.

// Each test's dates are read after this, so none of them crosses 12:00 UTC.
test.beforeEach(async ({ page }) => {
  await clearOfTurn();
  await setZone(MAIN, BEHIND);
  await signIn(page, process.env.E2E_TOKEN_MAIN);
});

const SOUTH = "fake-ao-2";
const EAST = "fake-ao-3";
const WEST = "fake-ao-4";

const updating = (page: Page) => page.getByText("Updating to today");
const menu = (page: Page) => page.getByRole("navigation", { name: "Main" });
const notice = (page: Page) => page.locator("[data-notice]");
const notSaved = (page: Page) => page.getByText("That did not save. Check your signal.", { exact: true });
const newDayMessage = (page: Page) =>
  page.getByRole("status").filter({ hasText: "It's a new day. Check the date and tap again." });
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("a new day locks every log button until the new Today arrives", async ({ page }) => {
  const before = localToday(BEHIND);
  const after = localToday(AHEAD);
  await page.clock.install();
  await page.goto("/log");
  await pickAo(page, "Fake AO South");
  // The big button, and the Log buttons of the lines.
  const logButtons = page.locator("button[data-main-action], li button[aria-label^='Log ']");
  const secondF = row(page, "2ndF event").getByRole("button", { name: /^Log / });
  await expect(dayBox(page)).toHaveValue(before);
  await expect(secondF).toBeEnabled();
  await expect(mainButton(page)).toBeEnabled();

  // The server's date turns, and the refresh is held back like slow signal.
  await setZone(MAIN, AHEAD);
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route(
    (url) => url.pathname === "/log",
    async (route) => {
      if (route.request().headers()["next-action"]) await held;
      await route.continue();
    },
  );
  await page.clock.setSystemTime(Date.now() + DAY);
  await comeBackToFront(page);

  await expect(secondF).toBeDisabled();
  expect(await logButtons.count()).toBeGreaterThan(2);
  for (const button of await logButtons.all()) await expect(button).toBeDisabled();
  await expect(updating(page)).toBeVisible();
  await expect(dayBox(page)).toHaveValue(before);

  release();
  await expect(dayBox(page)).toHaveValue(after);
  await expect(stripDay(page, after)).toHaveAttribute("aria-pressed", "true");
  await expect(stripDay(page, after)).toContainText("Today");
  await expect(updating(page)).toBeHidden();
  await expect(secondF).toBeEnabled();
});

test("a page left on screen turns over at midnight", async ({ page }) => {
  const before = localToday(BEHIND);
  const after = localToday(AHEAD);
  // Ten seconds before midnight on `before`, in the zone behind UTC.
  await page.clock.install({ time: Date.parse(`${addDays(before, 1)}T12:00:00Z`) - 10_000 });
  await page.goto("/log");
  await expect(dayBox(page)).toHaveValue(before);

  await page.clock.runFor(5_000);
  await expect(updating(page)).toBeHidden();
  await setZone(MAIN, AHEAD);
  await page.clock.runFor(10_000);

  await expect(dayBox(page)).toHaveValue(after);
  await expect(updating(page)).toBeHidden();
});

test("a tap on yesterday's page brought back by Back logs nothing and shows today", async ({ page }) => {
  const before = localToday(BEHIND);
  const after = localToday(AHEAD);
  await page.goto("/log");
  await page.getByRole("link", { name: "Me", exact: true }).click();
  await page.waitForURL("**/me");

  // The server's date turns. This phone's clock is a moment behind, so only the server knows.
  await setZone(MAIN, AHEAD);
  await page.goBack();
  await page.waitForURL("**/log");
  await expect(dayBox(page)).toHaveValue(before);
  await pickAo(page, "Fake AO South");
  const rows = await ledgerRows(MAIN);
  await mainButton(page).click();

  await expect(dayBox(page)).toHaveValue(after);
  await expect(updating(page)).toBeHidden();
  await expect(said(page)).toHaveCount(0);
  expect(await ledgerRows(MAIN)).toBe(rows);
});

test("an AO that does not meet on the picked day is offered only after Show all AOs, until the sheet closes", async ({ page }) => {
  await page.goto("/log");
  const west = sheet(page).getByRole("button", { name: /^Fake AO West/ });
  const showAll = sheet(page).getByRole("button", { name: "Show all AOs" });
  // Fake AO West is the only AO off on these days. On Sunday Fake AO Central is
  // off too, and takes the focus as the first one added.
  const off = dayBefore(localToday(BEHIND), (d) => [2, 4, 6].includes(d));

  await pickDay(page, off);
  await aoRow(page).click();
  await expect(sheet(page)).toBeVisible();
  await expect(west).toHaveCount(0);
  expect((await showAll.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await showAll.click();
  await expect(west).toBeFocused();
  await expect(showAll).toBeHidden();

  // Escape closes it and gives focus back, and it opens on the short list again.
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  await expect(aoRow(page)).toBeFocused();
  await aoRow(page).click();
  await expect(west).toHaveCount(0);
  // So does a tap outside it.
  await page.mouse.click(5, 5);
  await expect(sheet(page)).toHaveCount(0);
  await expect(aoRow(page)).toBeFocused();

  // Logging at it still works after Show all AOs: the server never reads the schedule.
  await pickAo(page, "Fake AO West");
  await tapMain(page);
  expect(await lastRow(MAIN)).toEqual({ day: off, aoId: WEST, kind: "credit" });
  await undoMain(page);
});

test("an AO picked on one day is never carried to another", async ({ page }) => {
  await page.goto("/log");
  const today = localToday(BEHIND);
  const on = dayBefore(today, (d) => [1, 3, 5].includes(d));
  const off = dayBefore(today, (d) => ![1, 3, 5].includes(d));
  await pickDay(page, on);
  await pickAo(page, "Fake AO West");
  await pickDay(page, off);
  await expect(aoRow(page)).not.toContainText("Fake AO West");
  await expect(mainButton(page)).not.toContainText("Fake AO West");
  await pickDay(page, on);
  await expect(aoRow(page)).toContainText("Fake AO West");
});

test("an Outpost shows 3 points, is never the default, and drops the Q line", async ({ page }) => {
  await addOutpost(MAIN);
  await page.goto("/log");
  const today = localToday(BEHIND);
  await expect(aoRow(page)).not.toContainText(OUTPOST_AO.name);
  await expect(row(page, "Outpost")).toHaveCount(0);
  await aoRow(page).click();
  await expect(sheet(page).getByRole("button", { name: new RegExp(`^${OUTPOST_AO.name}\\s*3 points`) })).toBeVisible();
  await expect(sheet(page).getByRole("button", { name: /^Fake AO East\s*1 point$/ })).toBeVisible();
  await page.keyboard.press("Escape");

  await pickAo(page, OUTPOST_AO.name);
  await expect(mainButton(page)).toContainText(`${OUTPOST_AO.name}, today, 3 points`);
  await expect(row(page, "Q a beatdown")).toHaveCount(0);
  await tapMain(page);
  expect(await lastRow(MAIN)).toEqual({ day: today, aoId: OUTPOST_AO.id, kind: "credit" });
  expect(await lastPoints(MAIN)).toBe(3);
  await undoMain(page);

  // Having posted there does not make it the default on another day.
  await pickDay(page, addDays(today, -1));
  await expect(aoRow(page)).not.toContainText(OUTPOST_AO.name);
});

test("a second AO on the same day logs, and each post reads back on its day", async ({ page }) => {
  await page.goto("/log");
  const today = localToday(BEHIND);
  // Today already has the seeded post: the button says so, and says who can change it.
  await expect(mainButton(page)).toContainText("Logged");
  await expect(mainButton(page)).toContainText("Fake AO North, today, 1 point");
  await pickAo(page, "Fake AO East");
  await expect(mainButton(page)).toContainText("I was there");
  await tapMain(page);
  expect(await lastRow(MAIN)).toEqual({ day: today, aoId: EAST, kind: "credit" });
  await expect(said(page)).toHaveText(/^Logged Fake AO East, 1 point\. -?\d+ points\.$/);
  await expect(notice(page)).toHaveCount(0);
  await expect(mainButton(page)).toBeFocused();
  await expect(page.getByText("Second AO? Change it above.")).toBeVisible();
  await undoMain(page);
  await expect(said(page)).toHaveText(/^Undone Fake AO East, today\. -?\d+ points\.$/);
  await expect(mainButton(page)).toBeFocused();
  await expect(notice(page)).toHaveCount(0);
});

test("a tap on the main button moves nothing, and Undo pressed at once does nothing", async ({ page }) => {
  await page.goto("/log");
  await pickAo(page, "Fake AO South");
  const below = page.getByRole("heading", { name: "Also today" });
  const at = (await below.boundingBox())!.y;
  const height = (await mainButton(page).boundingBox())!.height;
  await tapMain(page);
  expect((await mainButton(page).boundingBox())!.height).toBe(height);
  expect((await below.boundingBox())!.y).toBe(at);
  expect(await lastRow(MAIN)).toEqual({ day: localToday(BEHIND), aoId: SOUTH, kind: "credit" });

  const rows = await ledgerRows(MAIN);
  await underUndo(page).click();
  await page.waitForTimeout(1_100);
  expect(await ledgerRows(MAIN)).toBe(rows);
  await expect(mainButton(page)).toContainText("Logged");
  await underUndo(page).click();
  await expect.poll(() => ledgerRows(MAIN)).toBe(rows + 1);
  await expect(mainButton(page)).toContainText("I was there");
});

test("undoing one of two posts shows the other, and a repeat tap leaves it alone", async ({ page }) => {
  await page.goto("/log");
  const today = localToday(BEHIND);
  await pickAo(page, "Fake AO East");
  await tapMain(page);
  // Read back from the page alone, with no AO picked by hand.
  await page.goto("/log");
  await expect(mainButton(page)).toContainText("Fake AO East");
  const rows = await ledgerRows(MAIN);
  await underUndo(page).click();
  await expect(mainButton(page)).toContainText("Fake AO North, today");
  await expect(mainButton(page)).toBeFocused();
  await underUndo(page).click();
  await page.waitForTimeout(500);
  expect(await ledgerRows(MAIN)).toBe(rows + 1);
  await expect(mainButton(page)).toContainText("Logged");
  // The focus is not taken again on another day.
  await stripDay(page, today).focus();
  await dayBox(page).fill(addDays(today, -1));
  await expect(stripDay(page, addDays(today, -1))).toHaveAttribute("aria-pressed", "true");
  await expect(mainButton(page)).not.toBeFocused();
});

test("a post already undone in another tab goes from this one too", async ({ page }) => {
  await page.goto("/log");
  await pickAo(page, "Fake AO East");
  await tapMain(page);
  const other = await page.context().newPage();
  await other.goto("/log");
  await expect(mainButton(other)).toContainText("Fake AO East");
  await undoMain(page);
  const rows = await ledgerRows(MAIN);
  await underUndo(other).click();
  await expect(mainButton(other)).not.toContainText("Fake AO East");
  expect(await ledgerRows(MAIN)).toBe(rows);
  await other.close();
});

test("an AO sheet left open overnight does not open again", async ({ page }) => {
  const before = localToday(BEHIND);
  await page.clock.install();
  await page.goto("/log");
  await aoRow(page).click();
  await expect(sheet(page)).toBeVisible();
  await setZone(MAIN, AHEAD);
  await page.clock.setSystemTime(Date.now() + DAY);
  await comeBackToFront(page);
  await expect(dayBox(page)).toHaveValue(localToday(AHEAD));
  await expect(sheet(page)).toHaveCount(0);
  await pickDay(page, before);
  await expect(sheet(page)).toHaveCount(0);
});

test("a save that got no answer offers Try again, which writes no second row", async ({ page }) => {
  await page.goto("/log");
  await pickAo(page, "Fake AO South");
  const rows = await ledgerRows(MAIN);
  // The server takes the tap, and its answer is lost on the way back. The next one is slow.
  let lost = false;
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route(
    (url) => url.pathname === "/log",
    async (route) => {
      if (!route.request().headers()["next-action"]) return route.continue();
      if (lost) {
        await held;
        return route.continue();
      }
      lost = true;
      await route.fetch();
      await route.abort();
    },
  );
  await mainButton(page).click();
  await expect(notSaved(page)).toBeVisible();
  await expect.poll(() => ledgerRows(MAIN)).toBe(rows + 1);
  const again = notice(page).getByRole("button", { name: "Try again" });
  await again.click();
  // A second tap while it is on its way has nothing to press.
  await expect(again).toBeDisabled();
  release();
  await expect(mainButton(page)).toContainText("Logged");
  await expect(notice(page)).toHaveCount(0);
  expect(await ledgerRows(MAIN)).toBe(rows + 1);
  expect(await lastRow(MAIN)).toEqual({ day: localToday(BEHIND), aoId: SOUTH, kind: "credit" });
  await undoMain(page);
});

test("a post someone else logged says who, and has no Undo", async ({ page }) => {
  const day = addDays(localToday(BEHIND), -2);
  // An organizer's post, at an AO no other test posts at. Safe to add again.
  await run(
    MAIN,
    `insert into ledger_entry (id, season_id, pax_id, activity_id, rule_id, ao_id, kind, source, activity_date, points, claim_key, actor, request_id)
     select 'e2e-organizer-post', a.season_id, 'fake-pax-1', a.id, r.id, 'fake-ao-5', 'credit', 'organizer', $1, 1, 'e2e-organizer-post', 'org:e2e', 'e2e-organizer-post'
     from activity a join activity_rule r on r.activity_id = a.id join season s on s.id = a.season_id
     where a.slug = 'post' order by s.starts_on desc limit 1
     on conflict do nothing`,
    [day],
  );
  const [{ on }] = await run<{ on: string }>(MAIN, `select activity_date::text as on from ledger_entry where id = 'e2e-organizer-post'`);
  await page.goto("/log");
  await pickDay(page, on);
  await pickAo(page, "Fake AO Central");
  await expect(mainButton(page)).toContainText("Logged");
  await expect(page.getByText("Logged by an organizer")).toBeVisible();
  await expect(underUndo(page)).toHaveCount(0);
});

test("a week back through the date picker logs on the right day", async ({ page }) => {
  await page.goto("/log");
  const today = localToday(BEHIND);
  const day = addDays(today, -10);
  await pickDay(page, day);
  // A date outside the season is ignored and put back.
  await dayBox(page).fill(addDays(today, 30));
  await dayBox(page).blur();
  await expect(dayBox(page)).toHaveValue(day);
  await expect(stripDay(page, day)).toHaveAttribute("aria-pressed", "true");

  await pickAo(page, "Fake AO South");
  await tapMain(page);
  await expect(mainButton(page)).toContainText(`Fake AO South, ${when(day, today)}, 1 point`);
  await expect(stripDay(page, day)).toHaveAccessibleName(/, posted$/);
  expect(await lastRow(MAIN)).toEqual({ day, aoId: SOUTH, kind: "credit" });
  await undoMain(page);
});

test("Earlier, Later and Today move the strip a week at a time", async ({ page }) => {
  await page.goto("/log");
  const today = localToday(BEHIND);
  const later = page.getByRole("button", { name: "Later", exact: true });
  await expect(page.getByText("This week", { exact: true })).toBeVisible();
  await expect(later).toBeHidden();
  await page.getByRole("button", { name: "Earlier", exact: true }).click();
  await expect(dayBox(page)).toHaveValue(addDays(today, -7));
  await later.click();
  await expect(dayBox(page)).toHaveValue(today);
  await page.getByRole("button", { name: "Earlier", exact: true }).click();
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(dayBox(page)).toHaveValue(today);
  // Voice control finds a button by the words on it, so its spoken name has them, in order.
  for (const button of await page.locator("ol > li > button").all()) {
    const seen = (await button.textContent())!.trim();
    await expect(button).toHaveAccessibleName(new RegExp(`^${seen}\\b`));
  }
  await expect(dayBox(page)).toHaveAccessibleName("This week, pick a date");
  // A day still to come cannot be picked.
  const sunday = addDays(weekStart(today), 6);
  if (sunday > today) await expect(stripDay(page, sunday)).toBeDisabled();
});

test("a tier notice survives the new-day refresh", async ({ page }) => {
  const before = localToday(BEHIND);
  const after = localToday(AHEAD);
  const ahead = await tierJustAhead(MAIN);
  try {
    await page.clock.install();
    await page.goto("/log");
    await pickAo(page, "Fake AO East");
    await tapMain(page);
    expect(await lastRow(MAIN)).toEqual({ day: before, aoId: EAST, kind: "credit" });
    await expect(notice(page)).toContainText(`You reached ${ahead.tier}.`);

    await setZone(MAIN, AHEAD);
    const now = await page.evaluate(() => Date.now());
    await page.clock.setSystemTime(now + DAY);
    await comeBackToFront(page);
    await expect(dayBox(page)).toHaveValue(after);
    await expect(updating(page)).toBeHidden();
    await expect(notice(page)).toContainText(`You reached ${ahead.tier}.`);

    // The phone's clock back in step with the server's, then undo, which also
    // leaves the database as it was.
    await page.clock.setSystemTime(now);
    await setZone(MAIN, BEHIND);
    await page.goto("/log");
    await pickAo(page, "Fake AO East");
    await undoMain(page);
  } finally {
    await ahead.restore();
  }
});

test.describe("with a tier one point ahead", () => {
  // The season's own tiers are put back after, so no other test sees this one.
  let ahead: Awaited<ReturnType<typeof tierJustAhead>>;
  test.beforeEach(async () => {
    ahead = await tierJustAhead(MAIN);
  });
  test.afterEach(async () => {
    await ahead.restore();
  });

  /** Logs a one-tap line, whose points cross the tier and raise the notice. */
  async function logLine(page: Page, line: string) {
    await row(page, line).getByRole("button", { name: new RegExp(`^Log ${line}, `) }).click();
    await expect(notice(page)).toContainText(`You reached ${ahead.tier}.`);
    expect((await lastRow(MAIN)).day).toBe(localToday(BEHIND));
  }

  test("the main button's log says so, and again after an undo", async ({ page }) => {
    await page.goto("/log");
    // A day back and another AO than the seeded post, so the tap is free to log.
    const day = addDays(localToday(BEHIND), -11);
    await pickDay(page, day);
    await pickAo(page, "Fake AO South");
    await tapMain(page);
    expect(await lastRow(MAIN)).toEqual({ day, aoId: SOUTH, kind: "credit" });
    await expect(notice(page)).toContainText(`You reached ${ahead.tier}.`);
    // A decorative icon in the same status region.
    await expect(notice(page).locator("svg[aria-hidden='true']").first()).toBeVisible();
    await undoMain(page);
    await expect(notice(page)).toHaveCount(0);
    // Back below the line: logging again crosses it again.
    await tapMain(page);
    await expect(notice(page)).toContainText(`You reached ${ahead.tier}.`);
    await undoMain(page);
  });

  test("on a phone, logging from far down the page keeps the notice on screen", async ({ page }) => {
    await page.goto("/log");
    await openFold(page, "Season goals");
    // A one-tap goal near the end of the page, so it is scrolled well past the top.
    const log = row(page, "Read a chapter aloud").getByRole("button", { name: /^Mark Read a chapter aloud done, / });
    await log.evaluate((el) => el.scrollIntoView({ block: "center" }));
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
    await log.click();
    await expect(notice(page)).toContainText(`You reached ${ahead.tier}.`);
    await expect(row(page, "Read a chapter aloud")).toContainText("Done ");
    expect((await lastRow(MAIN)).day).toBe(localToday(BEHIND));
    await expect(notice(page)).toBeInViewport({ ratio: 1 });
    const [n, bar] = [(await notice(page).boundingBox())!, (await menu(page).boundingBox())!];
    expect(n.y + n.height).toBeLessThanOrEqual(bar.y);
    expect((await notice(page).getByRole("button", { name: "Close this message" }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await undoOnMe(page, "Read a chapter aloud");
  });

  test("closing a notice at the end of the page moves no line", async ({ page }) => {
    await page.goto("/log");
    await logLine(page, "2ndF event");
    const close = page.getByRole("button", { name: "Close this message" });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const last = page.locator("main li:visible").last();
    const at = (await last.boundingBox())!.y;
    await close.click();
    await expect(close).toBeHidden();
    expect((await last.boundingBox())!.y).toBe(at);
    await expect(mainButton(page)).toBeFocused();
    await undoOnMe(page, "2ndF event");
  });

  test("a button reached by keyboard is never under the notice or the bottom bar", async ({ page }) => {
    await page.goto("/log");
    await logLine(page, "2ndF event");
    const buttons = page.getByRole("listitem").getByRole("button", { name: /^Log / });
    await page.evaluate(() => window.scrollTo(0, 0));
    for (const button of await buttons.all()) {
      await button.focus();
      const [b, n] = [(await button.boundingBox())!, (await notice(page).boundingBox())!];
      const bar = (await menu(page).boundingBox())!;
      expect(b.y + b.height, (await button.getAttribute("aria-label"))!).toBeLessThanOrEqual(Math.min(n.y, bar.y));
    }
    await undoOnMe(page, "2ndF event");
  });
});

test("with text at 200% the total stays on one line and nothing scrolls sideways", async ({ page }) => {
  for (const path of ["/log", "/me"]) {
    await page.goto(path);
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    const number = page.getByRole("region", { name: "Your total" }).getByText(/^\d+ points$/);
    const lines = await number.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el.firstChild!);
      return range.getClientRects().length;
    });
    expect(lines, path).toBe(1);
    if (path === "/log") {
      await page.getByRole("button", { name: /^More ways to earn/ }).click();
      await page.getByRole("button", { name: /^Season goals/ }).click();
      await expect(page.getByRole("button", { name: /^Undo Pre-party/ })).toBeVisible();
    }
    // No plain word is cut in two: the strip's days, the rows, the picked AO.
    const cut = await page.locator("main ol button > span:first-child, main li p, main button span, main button").evaluateAll((parts) =>
      parts.flatMap((el) => {
        const text = el.firstChild;
        if (!(text instanceof Text)) return [];
        return [...text.data.matchAll(/\S{2,11}(?!\S)/g)].flatMap((word) => {
          const range = document.createRange();
          range.setStart(text, word.index);
          range.setEnd(text, word.index + word[0].length);
          const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
          return lines.size > 1 && !word[0].includes("-") ? [word[0]] : [];
        });
      }),
    );
    expect(cut, path).toEqual([]);
    const spilled = await page.locator("main button").evaluateAll((all) =>
      all.flatMap((b) => (b.scrollWidth > b.clientWidth + 1 ? [b.textContent] : [])),
    );
    expect(spilled, path).toEqual([]);
    expect(await overflow(page), path).toBeLessThanOrEqual(0);
  }
});

test("an Undo that does not save says so without squeezing the words beside it", async ({ page }) => {
  await page.goto("/log");
  await pickAo(page, "Fake AO South");
  await tapMain(page);
  expect(await lastRow(MAIN)).toEqual({ day: localToday(BEHIND), aoId: SOUTH, kind: "credit" });
  await page.waitForTimeout(1_100);
  const offline = (route: Route) => (route.request().method() === "POST" ? route.abort() : route.fallback());

  const words = page.getByText("Second AO? Change it above.");
  let width = (await words.boundingBox())!.width;
  await page.route("**/*", offline);
  await underUndo(page).click();
  await expect(page.getByRole("alert").filter({ hasText: "That did not save." })).toBeVisible();
  expect((await words.boundingBox())!.width).toBe(width);
  await page.unroute("**/*", offline);
  await undoMain(page);

  await row(page, "2ndF event").getByRole("button", { name: /^Log / }).click();
  await expect(row(page, "2ndF event").getByText("Logged", { exact: true })).toBeVisible();
  expect((await lastRow(MAIN)).day).toBe(localToday(BEHIND));
  await page.goto("/me");
  const box = page.getByRole("listitem").filter({ has: page.getByRole("button", { name: /^Undo 2ndF event/ }) });
  const name = box.getByText("2ndF event");
  width = (await name.boundingBox())!.width;
  await page.route("**/*", offline);
  await box.getByRole("button", { name: /^Undo/ }).click();
  await expect(box.getByRole("alert")).toContainText("That did not save.");
  expect((await name.boundingBox())!.width).toBe(width);
  expect((await box.boundingBox())!.height).toBeLessThan(140);
  await page.unroute("**/*", offline);
  await page.getByRole("button", { name: /^Undo 2ndF event/ }).click();
  await expect(page.getByText(/^Undone: /)).toBeInViewport({ ratio: 1 });
});

test("the menu's Log link puts a day and AO picked by hand back to today", async ({ page }) => {
  await page.goto("/log");
  const today = localToday(BEHIND);
  await pickAo(page, "Fake AO East");
  await pickDay(page, addDays(today, -3));
  await menu(page).getByRole("link", { name: "Log", exact: true }).click();
  await expect(dayBox(page)).toHaveValue(today);
  await expect(aoRow(page)).not.toContainText("Fake AO East");
});

for (const width of [320, 390, 1280]) {
  test(`at ${width} px the menu marks the page, its links are 44 px tall and nothing scrolls sideways`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    for (const [path, link, current] of [
      ["/log", "Log", "page"],
      ["/me", "Me", "page"],
      ["/board", "Board", "page"],
      // Another PAX's page counts as Board.
      ["/pax/fake-pax-2", "Board", "true"],
      // A screen under Me marks its tab.
      ["/scorecard", "Me", "true"],
    ]) {
      await page.goto(path);
      await expect(menu(page).getByRole("link", { name: link, exact: true })).toHaveAttribute("aria-current", current);
      await expect(menu(page).locator("[aria-current]")).toHaveCount(1);
      for (const tab of await menu(page).getByRole("link").all()) {
        expect((await tab.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
  });
}

test("Scorecard and Install sit under Me, with a way back", async ({ page }) => {
  for (const [link, path] of [
    ["Scorecard", "/scorecard"],
    [`Put ${region.shortName} on your home screen`, "/install"],
  ]) {
    await page.goto("/me");
    await page.getByRole("link", { name: link }).click();
    await page.waitForURL(`**${path}`);
    await expect(menu(page).getByRole("link", { name: "Me", exact: true })).toHaveAttribute("aria-current", "true");
    await page.getByRole("link", { name: "Back to Me" }).click();
    await page.waitForURL("**/me");
  }
});

test("signed out, the scorecard and Install have no menu, only the way to the front page", async ({ page, context }) => {
  await context.clearCookies();
  for (const path of ["/scorecard", "/install"]) {
    await page.goto(path);
    await expect(page.getByRole("link", { name: "Front page" })).toHaveAttribute("href", "/");
    await expect(menu(page)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Back to Me" })).toHaveCount(0);
  }
});

test("each Log button and Undo button names its line", async ({ page }) => {
  await page.goto("/log");
  await openFold(page, "More ways to earn");
  const buttons = page.getByRole("listitem").getByRole("button", { name: /^Log / });
  expect(await buttons.count()).toBeGreaterThan(3);
  const names = await buttons.evaluateAll((all) => all.map((b) => b.getAttribute("aria-label")));
  expect(new Set(names).size).toBe(names.length);

  await pickAo(page, "Fake AO East");
  await tapMain(page);
  expect(await lastRow(MAIN)).toEqual({ day: localToday(BEHIND), aoId: EAST, kind: "credit" });
  await expect(page.getByRole("button", { name: "Undo Fake AO East, today", exact: true })).toBeVisible();
  await undoMain(page);

  await row(page, "2ndF event").getByRole("button", { name: "Log 2ndF event, 2 points", exact: true }).click();
  await expect(row(page, "2ndF event").getByText("Logged", { exact: true })).toBeVisible();
  expect((await lastRow(MAIN)).day).toBe(localToday(BEHIND));
  await page.goto("/me");
  await page.getByRole("button", { name: /^Undo 2ndF event, / }).first().click();
  await expect(page.getByRole("button", { name: /^Undo 2ndF event, / })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Saving" })).toHaveCount(0);

  // A line with a note: its sheet's button says what it pays. Two entries on one
  // line and day differ by their note.
  await page.goto("/log");
  await openFold(page, "More ways to earn");
  for (const [i, note] of ["Fake One", "Fake Two"].entries()) {
    await page.getByRole("button", { name: "Log Bring an FNG (first-timer), 3 points" }).click();
    await sheet(page).getByLabel("Note").fill(note);
    await sheet(page).getByRole("button", { name: "Log it, 3 points" }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(row(page, "Bring an FNG")).toContainText(`${i + 1} of 3 logged`);
    expect((await lastRow(MAIN)).day).toBe(localToday(BEHIND));
  }
  await page.goto("/me");
  for (const note of ["Fake One", "Fake Two"]) {
    const one = page.getByRole("button", { name: new RegExp(`^Undo Bring an FNG.*, ${note}, `) });
    await expect(one).toHaveCount(1);
    await one.click();
    await expect(one).toHaveCount(0);
    // The button is called Saving until the undo lands, and leaving sooner could drop it.
    await expect(page.getByRole("button", { name: "Saving" })).toHaveCount(0);
    // A tap within a second of an undo is taken for the same tap, landing again.
    await page.waitForTimeout(1_100);
  }
});

test("the Q row logs at the AO picked above", async ({ page }) => {
  await page.goto("/log");
  await pickAo(page, "Fake AO East");
  const q = row(page, "Q a beatdown");
  await expect(q).toContainText("At Fake AO East");
  await q.getByRole("button", { name: "Log Q a beatdown, 2 points", exact: true }).click();
  await expect(q.getByText("Logged", { exact: true })).toBeVisible();
  expect(await lastRow(MAIN)).toEqual({ day: localToday(BEHIND), aoId: EAST, kind: "credit" });
  await undoOnMe(page, "Q a beatdown");
});

test("a new day found offline waits for the signal, then shows today", async ({ page, context }) => {
  const after = localToday(AHEAD);
  await page.clock.install();
  await page.goto("/log");
  await pickAo(page, "Fake AO East");

  await setZone(MAIN, AHEAD);
  await context.setOffline(true);
  // A tap with no signal leaves a notice that belongs to the old day.
  await mainButton(page).click();
  await expect(notSaved(page)).toBeVisible();
  await page.clock.setSystemTime(Date.now() + DAY);
  await comeBackToFront(page);
  await expect(updating(page)).toBeVisible();
  const retry = page.getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(page.getByText(/No signal/)).toBeVisible();
  await expect(page).toHaveURL(/\/log$/);

  await context.setOffline(false);
  await expect(dayBox(page)).toHaveValue(after);
  await expect(updating(page)).toBeHidden();
  await expect(mainButton(page)).toBeVisible();
  await expect(notSaved(page)).toBeHidden();
});

test("a tap refused for a new day says so, and the tap after it logs the new day", async ({ page, context }) => {
  const after = localToday(AHEAD);
  await page.goto("/log");
  await pickAo(page, "Fake AO South");
  await context.setOffline(true);
  await mainButton(page).click();
  await expect(notSaved(page)).toBeVisible();

  // Back online after midnight. The phone's clock is a moment behind, so only the server knows.
  await setZone(MAIN, AHEAD);
  await context.setOffline(false);
  const rows = await ledgerRows(MAIN);
  await mainButton(page).click();
  await expect(dayBox(page)).toHaveValue(after);
  await expect(updating(page)).toBeHidden();
  await expect(newDayMessage(page)).toBeVisible();
  await expect(notSaved(page)).toBeHidden();
  expect(await ledgerRows(MAIN)).toBe(rows);

  // Tapped again as the message says, it logs the new day.
  await pickAo(page, "Fake AO South");
  await tapMain(page);
  await expect(mainButton(page)).toContainText("Fake AO South, today");
  await expect(newDayMessage(page)).toBeHidden();
  expect(await lastRow(MAIN)).toEqual({ day: after, aoId: SOUTH, kind: "credit" });
  await undoMain(page);
});

test("an undo on my page refused for a new day says so, and the next tap undoes", async ({ page }) => {
  await page.goto("/log");
  await pickAo(page, "Fake AO East");
  await tapMain(page);
  expect(await lastRow(MAIN)).toEqual({ day: localToday(BEHIND), aoId: EAST, kind: "credit" });
  await page.getByRole("link", { name: "Me", exact: true }).click();
  await page.waitForURL("**/me");

  await setZone(MAIN, AHEAD);
  const entry = page
    .getByRole("listitem")
    .filter({ hasText: "Fake AO East" })
    .filter({ has: page.getByRole("button", { name: "Undo" }) });
  await expect(entry).toHaveCount(1);
  const rows = await ledgerRows(MAIN);
  await entry.getByRole("button", { name: "Undo" }).click();
  await expect(entry.getByRole("status")).toHaveText("It's a new day. Check the date and tap again.");
  await expect(updating(page)).toBeHidden();
  expect(await ledgerRows(MAIN)).toBe(rows);

  await entry.getByRole("button", { name: "Undo" }).click();
  // The row leaves the list, and the database has one more.
  await expect.poll(() => ledgerRows(MAIN)).toBe(rows + 1);
  await expect(entry).toHaveCount(0);
});

test("the main button and Undo say Saving and are disabled from the tap until the answer", async ({ page }) => {
  await page.goto("/log");
  await pickAo(page, "Fake AO East");
  // Weak signal: every log and undo takes two seconds to answer.
  let posts = 0;
  await page.route(
    (url) => url.pathname === "/log",
    async (route) => {
      if (route.request().headers()["next-action"]) {
        posts++;
        await new Promise((r) => setTimeout(r, 2_000));
      }
      await route.continue();
    },
  );

  const main = mainButton(page);
  await main.click();
  await expect(main).toBeDisabled({ timeout: 100 });
  await expect(main).toContainText("Saving", { timeout: 100 });
  await main.click({ force: true });
  await expect(main).toContainText("Logged");
  expect(posts).toBe(1);
  expect(await lastRow(MAIN)).toEqual({ day: localToday(BEHIND), aoId: EAST, kind: "credit" });

  await page.waitForTimeout(1_100);
  // By place, because its name changes to Saving.
  const undo = page.getByText("Second AO? Change it above.").locator("xpath=..").getByRole("button");
  await undo.click();
  await expect(undo).toBeDisabled({ timeout: 100 });
  await expect(undo).toHaveText("Saving", { timeout: 100 });
  await undo.click({ force: true });
  await expect(main).toContainText("I was there");
  expect(posts).toBe(2);
});

test("after Back in Safari, the page shows what the next tap logs", async ({ page, browserName }) => {
  test.skip(browserName !== "webkit", "WebKit restores old picker values on Back; Chromium does not");
  await page.goto("/log");
  const today = localToday(BEHIND);
  await pickDay(page, addDays(today, -1));
  await pickAo(page, "Fake AO South");

  // A full-page visit by address, then Back.
  await page.goto("/scorecard");
  await page.goBack();
  await page.waitForURL("**/log");

  // Once the page has loaded, the button says what the strip and the date picker show.
  let day = "";
  await expect(async () => {
    day = await dayBox(page).inputValue();
    await expect(stripDay(page, day)).toHaveAttribute("aria-pressed", "true", { timeout: 100 });
    expect(await mainButton(page).textContent()).toContain(when(day, today));
  }).toPass({ timeout: 5_000 });

  await pickAo(page, "Fake AO South");
  await tapMain(page);
  expect(await lastRow(MAIN)).toEqual({ day, aoId: SOUTH, kind: "credit" });
  await undoMain(page);
});

test("at 320 px the strip fits, and every control is large enough", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/log");
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  const days = page.locator("main ol > li > button");
  await expect(days).toHaveCount(7);
  for (const day of await days.all()) {
    const box = (await day.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(34);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
  }
  await pickDay(page, addDays(localToday(BEHIND), -7));
  for (const control of [
    dayBox(page),
    aoRow(page),
    mainButton(page),
    page.getByRole("button", { name: "Earlier", exact: true }),
    page.getByRole("button", { name: "Later", exact: true }),
    page.getByRole("button", { name: "Today", exact: true }),
  ]) {
    const box = (await control.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
  }
  await aoRow(page).click();
  for (const button of await sheet(page).getByRole("button").all()) {
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
});

test("a goal whose dates ended shows them, and logs at the price in force on a day inside them", async ({ page }) => {
  const special = await addExpiredSpecial(MAIN, "Fake old special");
  try {
    await page.goto("/log");
    await openFold(page, "Season goals");
    const line = row(page, "Fake old special");
    const mark = line.getByRole("button", { name: /^Mark Fake old special done, / });

    // After its last day it says its dates and which day to pick, and has nothing to tap.
    await pickDay(page, special.outside);
    await expect(line).toContainText(`${monthDay(special.first)} to ${monthDay(special.last)}`);
    await expect(line).toContainText(/Pick a .+ to mark it/);
    await expect(line.getByRole("button")).toHaveCount(0);
    // After the price change it shows 7.
    await pickDay(page, special.after);
    await expect(line).toContainText("7 points");

    // Before the change it shows 2, and the ledger row has 2.
    await pickDay(page, special.before);
    await expect(line).toContainText("2 points");
    await mark.click();
    await expect(line).toContainText(`Done ${monthDay(special.before)}, +2`);
    await expect(said(page)).toContainText("Logged Fake old special, 2 points.");
    expect(await lastPoints(MAIN)).toBe(2);
    expect((await lastRow(MAIN)).day).toBe(special.before);
    // Undone from its own row.
    await page.waitForTimeout(1_100);
    await line.getByRole("button", { name: /^Undo Fake old special, / }).click();
    await expect(mark).toBeVisible();
    await expect(said(page)).toHaveText(/^Undone Fake old special, .+\. -?\d+ points\.$/);
  } finally {
    await retireSpecial(MAIN, special.id);
  }
});

test("a note sheet refuses an empty note, and gives focus back when closed", async ({ page }) => {
  await page.goto("/log");
  await openFold(page, "More ways to earn");
  const opener = page.getByRole("button", { name: "Log Post DR (downrange), 3 points" });
  const rows = await ledgerRows(MAIN);
  await opener.click();
  await expect(sheet(page).getByText(NOTE_SEEN)).toBeVisible();
  await sheet(page).getByLabel("Note").fill("   ");
  await sheet(page).getByRole("button", { name: "Log it, 3 points" }).click();
  await expect(sheet(page).getByRole("alert")).toHaveText("Add a short note first.");
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect(await ledgerRows(MAIN)).toBe(rows);
  // The fold stays open through a log.
  await row(page, "Serve in the community").getByRole("button", { name: /^Log / }).click();
  await expect(row(page, "Serve in the community").getByText("Logged", { exact: true })).toBeVisible();
  await expect(opener).toBeVisible();
  await page.waitForTimeout(1_100);
  await row(page, "Serve in the community").getByRole("button", { name: /^Undo Serve/ }).click();
  await expect(row(page, "Serve in the community").getByRole("button", { name: /^Log / })).toBeVisible();
});

test("an FNG is logged three times in a day, then no more", async ({ page }) => {
  await page.goto("/log");
  // A day of its own, so no other test's FNG counts against the three.
  const day = addDays(localToday(BEHIND), -12);
  await pickDay(page, day);
  await openFold(page, "More ways to earn");
  const fng = row(page, "Bring an FNG");
  const log = fng.getByRole("button", { name: /^Log / });
  for (const n of [1, 2, 3]) {
    await log.click();
    await sheet(page).getByLabel("Note").fill(`Fake Newcomer ${n}`);
    await sheet(page).getByRole("button", { name: "Log it, 3 points" }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(fng).toContainText(`${n} of 3 logged`);
    expect((await lastRow(MAIN)).day).toBe(day);
  }
  await expect(log).toHaveCount(0);
  // Undone newest first, which leaves the database as it was.
  for (const n of [2, 1, 0]) {
    await page.waitForTimeout(1_100);
    await fng.getByRole("button", { name: /^Undo Bring an FNG/ }).click();
    if (n) await expect(fng).toContainText(`${n} of 3 logged`);
    else await expect(fng).not.toContainText("of 3 logged");
  }
});

test("a PAX with something logged does not see the privacy sentence on Log", async ({ page }) => {
  await page.goto("/log");
  await expect(mainButton(page)).toBeVisible();
  await expect(page.getByText(SEEN)).toHaveCount(0);
});

test("marking a goal done moves nothing, and puts Undo clear of the tap", async ({ page }) => {
  await page.goto("/log");
  await openFold(page, "Season goals");
  const goal = row(page, "Read a chapter aloud");
  const mark = goal.getByRole("button", { name: /^Mark Read a chapter aloud/ });
  const next = row(page, "Lead a study");
  await mark.scrollIntoViewIfNeeded();
  const tapped = (await mark.boundingBox())!;
  const below = (await next.boundingBox())!.y;

  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route(
    (url) => url.pathname === "/log",
    async (route) => {
      if (route.request().headers()["next-action"]) await held;
      await route.continue();
    },
  );
  await mark.click();
  const saving = goal.getByRole("button", { name: "Saving" });
  await expect(saving).toBeVisible();
  expect(await saving.boundingBox()).toEqual(tapped);
  release();

  const undo = goal.getByRole("button", { name: /^Undo Read a chapter aloud/ });
  await expect(undo).toBeVisible();
  const box = (await undo.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(tapped.x);
  expect((await next.boundingBox())!.y).toBe(below);
  expect((await lastRow(MAIN)).day).toBe(localToday(BEHIND));
  await page.waitForTimeout(1_100);
  await undo.click();
  await expect(mark).toBeVisible();
});

/** Opens the downrange note sheet, well down the page, with a note typed in. */
async function openNote(page: Page) {
  await page.goto("/log");
  await openFold(page, "More ways to earn");
  await page.getByRole("button", { name: "Log Post DR (downrange), 3 points" }).click();
  await sheet(page).getByLabel("Note").fill("Fake place");
}

for (const [how, found] of [
  ["a tap", (page: Page) => sheet(page).getByRole("button", { name: "Log it, 3 points" }).click()],
  ["coming back to the app", comeBackToFront],
] as const)
  test(`a new day found offline by ${how} closes the note sheet, and says why in view`, async ({ page, context }) => {
    await page.clock.install();
    await openNote(page);
    const rows = await ledgerRows(MAIN);
    await setZone(MAIN, AHEAD);
    await context.setOffline(true);
    await page.clock.setSystemTime(Date.now() + DAY);
    await found(page);
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByText(/No signal/)).toBeInViewport();
    await expect(page.getByRole("button", { name: "Try again" })).toBeInViewport({ ratio: 1 });
    await context.setOffline(false);
    await expect(dayBox(page)).toHaveValue(localToday(AHEAD));
    await expect(sheet(page)).toHaveCount(0);
    expect(await ledgerRows(MAIN)).toBe(rows);
  });

test("a new day in the grace days closes the note sheet, though the day picked stays the same", async ({ page }) => {
  const [season] = await run<{ ends_on: string }>(MAIN, "select ends_on::text from season");
  const last = addDays(localToday(BEHIND), -1);
  try {
    await run(MAIN, "update season set ends_on = $1", [last]);
    await page.clock.install();
    await openNote(page);
    await expect(dayBox(page)).toHaveValue(last);
    const rows = await ledgerRows(MAIN);
    await setZone(MAIN, AHEAD);
    await page.clock.setSystemTime(Date.now() + DAY);
    await sheet(page).getByRole("button", { name: "Log it, 3 points" }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(newDayMessage(page)).toBeInViewport();
    await expect(dayBox(page)).toHaveValue(last);
    expect(await ledgerRows(MAIN)).toBe(rows);
  } finally {
    await run(MAIN, "update season set ends_on = $1", [season.ends_on]);
  }
});

test("logging a line whose name is long leaves the rows below where they were", async ({ page }) => {
  await page.goto("/log");
  await openFold(page, "More ways to earn");
  await openFold(page, "Season goals");
  for (const name of ["Long ruck or run away from any AO", "Finish the long winter book"]) {
    const line = row(page, name);
    const { height } = (await line.boundingBox())!;
    await line.getByRole("button", { name: /^(Log|Mark) / }).click();
    const undo = line.getByRole("button", { name: /^Undo / });
    await expect(undo).toBeVisible();
    expect((await line.boundingBox())!.height, name).toBe(height);
    await page.waitForTimeout(1_100);
    await undo.click();
    await expect(undo).toHaveCount(0);
    expect((await line.boundingBox())!.height, name).toBe(height);
    await page.waitForTimeout(1_100);
  }
});

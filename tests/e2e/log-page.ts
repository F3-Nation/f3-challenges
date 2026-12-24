// What a PAX does on /log, shared by the browser tests that log.
import { expect, type Page } from "@playwright/test";
import { addDays } from "@/app/lib/dates";
import { shortDay } from "@/app/lib/log-lines";

export const mainButton = (page: Page) => page.locator("[data-main-action]");
/** The native date input behind the week's name. It always holds the selected day. */
export const dayBox = (page: Page) => page.getByLabel(/^(This week|Week of .+), pick a date$/);
/** The row that names the picked AO and opens the AO sheet. */
export const aoRow = (page: Page) => page.getByRole("button", { name: /(Change|Pick)$/ });
export const sheet = (page: Page) => page.getByRole("dialog");
/** The off-screen line that reads a save or an undo out. */
export const said = (page: Page) => page.getByRole("status").filter({ hasText: /^(Logged|Undone) / });
export const underUndo = (page: Page) => page.getByRole("button", { name: /^Undo Fake / });
export const row = (page: Page, line: string) => page.getByRole("listitem").filter({ hasText: line });

/** Opens a folded part of /log, when it is closed. */
export async function openFold(page: Page, name: "More ways to earn" | "Season goals") {
  const fold = page.getByRole("button", { name: new RegExp(`^${name}`) });
  if ((await fold.getAttribute("aria-expanded")) === "false") await fold.click();
  await expect(fold).toHaveAttribute("aria-expanded", "true");
}

const part = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
/** A day on the strip, by its spoken name: "Mon 4 January, posted", or "Today 4 January, posted". */
export const stripDay = (page: Page, day: string) =>
  page.getByRole("button", { name: new RegExp(`^(Today|${part(day, { weekday: "short" })}) ${Number(day.slice(8))} ${part(day, { month: "long" })}, `) });

export const when = (day: string, today: string) => (day === today ? "today" : shortDay(day));

export async function pickDay(page: Page, day: string) {
  await dayBox(page).fill(day);
  await expect(stripDay(page, day)).toHaveAttribute("aria-pressed", "true");
}

/** Picks an AO in the sheet, asking for all of them when it does not meet that day. */
export async function pickAo(page: Page, name: string) {
  await aoRow(page).click();
  const choice = sheet(page).getByRole("button", { name: new RegExp(`^${name}`) });
  if (!(await choice.count())) await sheet(page).getByRole("button", { name: "Show all AOs" }).click();
  await choice.click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(aoRow(page)).toContainText(name);
}

/** Taps the main button and waits for it to say Logged. */
export async function tapMain(page: Page) {
  await mainButton(page).click();
  await expect(mainButton(page)).toContainText("Logged");
}

/** Undoes the post the main button logged, which leaves the database as it was. */
export async function undoMain(page: Page) {
  // Undo ignores a tap for a second after a save.
  await page.waitForTimeout(1_100);
  await underUndo(page).click();
  await expect(mainButton(page)).not.toContainText("Logged");
}

/** Undoes the newest entry of a line on Me, where every row can be undone, and comes back. */
export async function undoOnMe(page: Page, line: string) {
  await page.goto("/me");
  // Earlier days are folded.
  for (const summary of await page.locator("main summary").all()) await summary.click();
  const buttons = page.getByRole("button", { name: new RegExp(`^Undo ${line.replace(/[()]/g, "\\$&")}`) });
  const before = await buttons.count();
  await buttons.first().click();
  await expect(buttons).toHaveCount(before - 1);
  await page.goto("/log");
}

/** The nearest day before `today` that meets `wanted`, such as a weekday. */
export function dayBefore(today: string, wanted: (weekday: number) => boolean) {
  let day = addDays(today, -1);
  while (!wanted(new Date(`${day}T00:00:00Z`).getUTCDay())) day = addDays(day, -1);
  return day;
}

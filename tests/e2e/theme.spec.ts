import type { Page } from "@playwright/test";
import { BAR, THEME_SCRIPT } from "@/app/theme-script";
import { expect, signIn, test } from "./fixtures";

const rgb = (hex: string) => {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`;
};
const DARK_PAGE = rgb(BAR.dark);
const LIGHT_PAGE = rgb(BAR.light);

// What the browser painted for the page, read as soon as the document is parsed.
const pageColor = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
const attr = (page: Page) => page.evaluate(() => document.documentElement.getAttribute("data-theme"));
const choice = (page: Page, which: "system" | "light" | "dark") => page.locator(`[data-theme-choice="${which}"]`);

test("the theme script is in the server HTML, before the body", async ({ request }) => {
  const html = await (await request.get("/install")).text();
  const at = html.indexOf(THEME_SCRIPT);
  expect(at).toBeGreaterThan(-1);
  expect(at).toBeLessThan(html.indexOf("<body"));
});

test("Dark on My page sets the attribute, survives a reload, and paints dark right after load", async ({ page }) => {
  await signIn(page, process.env.E2E_TOKEN_MAIN);
  await page.goto("/me");
  await expect(choice(page, "system")).toHaveAttribute("aria-pressed", "true");
  expect(await attr(page)).toBeNull();
  expect(await pageColor(page)).toBe(LIGHT_PAGE);

  await choice(page, "dark").click();
  await expect(choice(page, "dark")).toHaveAttribute("aria-pressed", "true");
  await expect(choice(page, "system")).toHaveAttribute("aria-pressed", "false");
  expect(await attr(page)).toBe("dark");
  expect(await pageColor(page)).toBe(DARK_PAGE);

  await page.reload({ waitUntil: "domcontentloaded" });
  expect(await attr(page)).toBe("dark");
  expect(await pageColor(page)).toBe(DARK_PAGE);
  await expect(choice(page, "dark")).toHaveAttribute("aria-pressed", "true");

  // System clears the choice again.
  await choice(page, "system").click();
  expect(await attr(page)).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem("theme"))).toBeNull();
  expect(await pageColor(page)).toBe(LIGHT_PAGE);
});

test("the switch buttons are 44 px tall and My page does not scroll sideways at 390 px", async ({ page }) => {
  await signIn(page, process.env.E2E_TOKEN_MAIN);
  await page.goto("/me");
  for (const which of ["system", "light", "dark"] as const) {
    const box = (await choice(page, which).boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test.describe("when the phone is dark", () => {
  test.use({ colorScheme: "dark" });

  test("System shows the dark page with no attribute on it", async ({ page }) => {
    await page.goto("/install", { waitUntil: "domcontentloaded" });
    expect(await attr(page)).toBeNull();
    expect(await pageColor(page)).toBe(DARK_PAGE);
  });

  test("Light stays light, and survives a reload", async ({ page }) => {
    await signIn(page, process.env.E2E_TOKEN_MAIN);
    await page.goto("/me");
    await expect(choice(page, "system")).toHaveAttribute("aria-pressed", "true");
    expect(await pageColor(page)).toBe(DARK_PAGE);

    await choice(page, "light").click();
    expect(await attr(page)).toBe("light");
    expect(await pageColor(page)).toBe(LIGHT_PAGE);

    await page.reload({ waitUntil: "domcontentloaded" });
    expect(await attr(page)).toBe("light");
    expect(await pageColor(page)).toBe(LIGHT_PAGE);
  });
});

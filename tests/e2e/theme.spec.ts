import type { Locator, Page } from "@playwright/test";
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
// Every theme-color meta in the head; Safari uses the first whose media matches.
const bars = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.getAttribute("content")));

test("the theme script is in the server HTML, before the body", async ({ request }) => {
  const html = await (await request.get("/install")).text();
  const at = html.indexOf(THEME_SCRIPT);
  expect(at).toBeGreaterThan(-1);
  expect(at).toBeLessThan(html.indexOf("<body"));
});

test("headings are set in Saira's condensed width", async ({ page }) => {
  await page.goto("/install");
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toBeVisible();
  const { loaded, condensed, normal } = await heading.evaluate(async (el) => {
    await document.fonts.ready;
    const width = (stretch: string) => {
      const range = document.createRange();
      el.style.fontStretch = stretch;
      range.selectNodeContents(el);
      return range.getBoundingClientRect().width;
    };
    el.style.whiteSpace = "nowrap";
    return {
      loaded: [...document.fonts].some((f) => /saira/i.test(f.family) && f.status === "loaded"),
      condensed: width(""),
      normal: width("100%"),
    };
  });
  expect(loaded).toBe(true);
  // The same words at the normal width take clearly more room.
  expect(normal).toBeGreaterThan(condensed * 1.1);
});

test("Dark on Me sets the attribute, paints dark right after load elsewhere, and survives client navigation", async ({ page }) => {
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
  await expect(choice(page, "dark")).toHaveAttribute("aria-pressed", "true");

  // A page with no switch, so only the head script can have set these.
  await page.goto("/install", { waitUntil: "domcontentloaded" });
  expect(await attr(page)).toBe("dark");
  expect(await pageColor(page)).toBe(DARK_PAGE);
  await page.waitForLoadState("load");
  expect(new Set(await bars(page))).toEqual(new Set([BAR.dark]));

  // Client navigation renders the server's metas again; they still follow Dark.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Me", exact: true }).click();
  await expect(page).toHaveURL(/\/me$/);
  await expect.poll(async () => new Set(await bars(page))).toEqual(new Set([BAR.dark]));

  // System clears the choice again.
  await choice(page, "system").click();
  expect(await attr(page)).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem("theme"))).toBeNull();
  expect(await pageColor(page)).toBe(LIGHT_PAGE);
});

test("a field with no ring of its own shows the ink ring, and a tab keeps its inset one", async ({ page }) => {
  const ring = (which: Locator) =>
    which.evaluate((el) => {
      const probe = document.createElement("i");
      probe.style.color = "var(--ink)";
      const ink = getComputedStyle(document.body.appendChild(probe)).color;
      probe.remove();
      const s = getComputedStyle(el);
      return [s.outlineStyle, s.outlineWidth, s.outlineOffset, s.outlineColor === ink];
    });
  await page.goto("/connect");
  const code = page.getByRole("textbox");
  await code.focus();
  expect(await ring(code)).toEqual(["solid", "2px", "2px", true]);

  await signIn(page, process.env.E2E_TOKEN_MAIN);
  // The date box is see-through, so its label wears the ring.
  const week = page.locator("label").filter({ has: page.locator('input[type="date"]') });
  await week.locator("input").focus();
  expect(await ring(week)).toEqual(["solid", "2px", "0px", true]);

  const tab = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Me", exact: true });
  // As if from the keyboard: Safari's Tab key skips links.
  await tab.evaluate((el) => el.focus({ focusVisible: true } as FocusOptions));
  expect(await ring(tab)).toEqual(["solid", "2px", "-2px", true]);
});

test("the switch buttons are 44 px tall and Me does not scroll sideways at 390 px", async ({ page }) => {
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

  test("Light stays light, and holds on a page with no switch", async ({ page }) => {
    await signIn(page, process.env.E2E_TOKEN_MAIN);
    await page.goto("/me");
    await expect(choice(page, "system")).toHaveAttribute("aria-pressed", "true");
    expect(await pageColor(page)).toBe(DARK_PAGE);

    await choice(page, "light").click();
    expect(await attr(page)).toBe("light");
    expect(await pageColor(page)).toBe(LIGHT_PAGE);

    await page.goto("/install", { waitUntil: "domcontentloaded" });
    expect(await attr(page)).toBe("light");
    expect(await pageColor(page)).toBe(LIGHT_PAGE);
    await page.waitForLoadState("load");
    expect(new Set(await bars(page))).toEqual(new Set([BAR.light]));
  });
});

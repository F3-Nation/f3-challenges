import { expect, test } from "./fixtures";

test("the /install tabs move with arrow, Home and End keys", async ({ page }) => {
  await page.goto("/install");
  const iphone = page.getByRole("tab", { name: "iPhone" });
  const android = page.getByRole("tab", { name: "Android" });
  const at = async (tab: typeof iphone) => {
    await expect(tab).toBeFocused();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", (await tab.getAttribute("id")) ?? "");
  };

  await iphone.focus();
  await at(iphone);
  for (const [key, tab] of [
    ["ArrowRight", android],
    ["ArrowRight", iphone],
    ["ArrowLeft", android],
    ["Home", iphone],
    ["End", android],
  ] as const) {
    await page.keyboard.press(key);
    await at(tab);
  }
});

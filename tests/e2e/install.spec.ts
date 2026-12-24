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

test("each /install tab plays a video that is really there", async ({ page, request }) => {
  await page.goto("/install");
  for (const name of ["iPhone", "Android"]) {
    await page.getByRole("tab", { name }).click();
    const src = await page.getByRole("tabpanel").locator("video source").getAttribute("src");
    const answer = await request.get(src!);
    expect(answer.status()).toBe(200);
    expect(answer.headers()["content-type"]).toContain("video/mp4");
  }
});

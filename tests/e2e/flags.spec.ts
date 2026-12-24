import { expect, test } from "./fixtures";

test("?flag= previews on this device, on any page, until it is stopped", async ({ page, context }) => {
  const bar = page.getByRole("complementary", { name: "Preview" });
  await page.goto("/scorecard");
  await expect(bar).toHaveCount(0);

  const set = await page.request.get("/scorecard?flag=flag-check", { maxRedirects: 0 });
  expect(set.status()).toBe(307);
  expect(set.headers().location).toBe("/scorecard");
  expect(set.headers()["set-cookie"]).toContain("ic_flags=flag-check");

  // WebKit will not send a Secure cookie to plain-http localhost, so set a plain one.
  await context.addCookies([{ name: "ic_flags", value: "flag-check", domain: "localhost", path: "/" }]);
  await page.goto("/connect");
  await expect(bar).toContainText("Preview on this device: flag-check on");
  await expect(bar.getByRole("link", { name: "Stop preview" })).toHaveAttribute("href", "?flag=none");
  const stop = await page.request.get("/connect?flag=none", { maxRedirects: 0 });
  expect(stop.headers()["set-cookie"]).toMatch(/ic_flags=;.*Max-Age=0/);
});

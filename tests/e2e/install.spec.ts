import { expect, signIn, test } from "./fixtures";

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
  // Alt with an arrow is the browser's Back, so the tab must stay where it is.
  await android.evaluate((el) =>
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true })),
  );
  await at(android);
});

test("each /install tab shows its own steps and a video that is really there", async ({ page, request }) => {
  await page.goto("/install");
  for (const [name, step, src] of [
    ["Android", "in Chrome and tap Continue", "/install-android-2027.mp4"],
    ["iPhone", "in Safari and tap Continue.", "/install-ios-2027.mp4"],
  ]) {
    await page.getByRole("tab", { name }).click();
    const panel = page.getByRole("tabpanel");
    await expect(panel.getByRole("listitem").first()).toContainText(step);
    await expect(panel.locator("video source")).toHaveAttribute("src", src);
    const answer = await request.get(src);
    expect(answer.status()).toBe(200);
    expect(answer.headers()["content-type"]).toContain("video/mp4");
  }
});

test.describe("on an Android phone", () => {
  test.use({ userAgent: "Mozilla/5.0 (Linux; Android 16; Pixel 8) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36" });

  test("/install opens on the Android tab", async ({ page }) => {
    await page.goto("/install");
    await expect(page.getByRole("tab", { name: "Android" })).toHaveAttribute("aria-selected", "true");
  });
});

test("the installed app says there is nothing to install", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "standalone", { get: () => true }));
  await page.goto("/install");
  await expect(page.getByText("Nothing to install here.")).toBeVisible();
});

for (const tab of ["iPhone", "Android"]) {
  test(`the ${tab} video has its space before it loads, so nothing on /install moves`, async ({ page }) => {
    const video = page.locator("video");
    const open = async () => {
      await page.goto("/install");
      await page.getByRole("tab", { name: tab }).click();
      return (await video.boundingBox())!.height;
    };
    await page.route("**/*.mp4", (route) => route.abort());
    const empty = await open();
    await page.unroute("**/*.mp4");
    await open();
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoHeight)).toBeGreaterThan(0);
    expect(Math.abs((await video.boundingBox())!.height - empty)).toBeLessThan(1);
  });
}

test("a code from /install connects the app, as /connect says", async ({ page, browser, baseURL }) => {
  const app = await browser.newContext({ baseURL });
  const connect = await app.newPage();
  await connect.goto("/log");
  await connect.waitForURL("**/connect");
  await expect(connect.getByText("Then tap Me, Put Iron Clad on your home screen, and Get my code.")).toBeVisible();

  await signIn(page, process.env.E2E_TOKEN_MAIN);
  await page.goto("/me");
  await page.getByRole("link", { name: "Put Iron Clad on your home screen" }).click();
  await page.getByRole("tab", { name: "iPhone" }).click();
  const status = page.getByRole("status");
  await expect(status).toBeEmpty();
  await page.getByRole("button", { name: "Get my code" }).click();
  await expect(status).toContainText(/\w{4} \w{4}/);
  const code = /\w{4} \w{4}/.exec((await status.textContent())!)![0];

  // A code that fails to load must not leave the old one on screen.
  await page.route("**/install", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await page.getByRole("button", { name: "Get a new code" }).click();
  await expect(page.getByText("Could not get a code. Check your signal and try again.")).toBeVisible();
  await expect(status).toBeEmpty();

  await connect.getByLabel("Code or link").fill(code);
  const [answer] = await Promise.all([
    connect.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/connect"),
    connect.getByRole("button", { name: "Connect" }).click(),
  ]);
  expect(await answer.headerValue("set-cookie")).toContain("ic_pax=");
  await app.close();
});

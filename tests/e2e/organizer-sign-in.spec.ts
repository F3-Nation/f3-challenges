import { signInLink } from "@/app/lib/sign-in-link";
import { addOrganizer, AWARDS, run } from "./db";
import { askForCode, expect, test } from "./fixtures";

test.use({ database: AWARDS });

const EMAIL = "organizer@example.com";

test.beforeEach(async ({ page }, testInfo) => {
  // Codes are limited per address, so each browser asks from its own.
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": `203.0.113.${testInfo.project.name === "chromium" ? 41 : 42}` });
  await addOrganizer(AWARDS, EMAIL);
});

test("the emailed link fills in the address and code, and signs in with one tap", async ({ page, baseURL }) => {
  const code = await askForCode(page, EMAIL);
  // Opened in the tab that asked for it, which only changes the hash.
  await page.goto(signInLink(baseURL!, EMAIL, code));
  await expect(page.getByText(`Signing in as ${EMAIL}.`)).toBeVisible();
  await expect(page.getByLabel("Code")).toHaveValue(code);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL("**/organizer/passkey");
  await page.getByRole("link", { name: "Skip for now" }).click();
  await page.waitForURL("**/organizer");
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();

  // The code works once.
  await page.context().clearCookies();
  await page.goto("about:blank");
  await page.goto(signInLink(baseURL!, EMAIL, code));
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "That code did not work." })).toBeVisible();
});

test("an organizer is led to a passkey, signs in with it unasked, then removes it", async ({ page, browserName, baseURL }) => {
  test.skip(browserName !== "chromium", "Only Chromium can fake a device that holds passkeys");
  const device = await page.context().newCDPSession(page);
  await device.send("WebAuthn.enable");
  const { authenticatorId } = await device.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const saved = () => run(AWARDS, "select 1 from passkey where user_id = 'e2e-organizer'");

  // The first code leads to a passkey, and the device's box opens by itself.
  await page.getByLabel("Code").fill(await askForCode(page, EMAIL));
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/organizer");
  expect(await saved()).toHaveLength(1);

  // From then on this device signs in as soon as an organizer page is opened.
  await page.context().clearCookies();
  await page.goto("/organizer");
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();

  const asked: string[] = [];
  page.on("request", (r) => void (r.url().endsWith("/passkey/generate-authenticate-options") && asked.push(r.url())));
  // An emailed link is used as it is, even here.
  await page.context().clearCookies();
  await page.goto("about:blank");
  await page.goto(signInLink(baseURL!, EMAIL, "123456"));
  await expect(page.getByLabel("Code")).toHaveValue("123456");
  await page.waitForLoadState("networkidle");
  expect(asked).toEqual([]);
  await page.goto("/organizer/sign-in");
  await page.waitForURL("**/organizer");
  expect(asked).toHaveLength(1);

  // Sign out stays signed out, until a tap.
  await page.goto("/organizer/more");
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL("**/organizer/sign-in?signed-out");
  await expect(page.getByRole("button", { name: "Use a passkey" })).toBeEnabled();
  await page.waitForLoadState("networkidle");
  expect(asked).toHaveLength(1);
  // A device that cannot check who is holding it is refused.
  await device.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: false });
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/passkey/generate-authenticate-options")),
    page.getByRole("button", { name: "Use a passkey" }).click(),
  ]);
  await expect(page.getByRole("button", { name: "Use a passkey" })).toBeEnabled();
  expect((await page.context().cookies()).filter((c) => c.name.includes("session_token"))).toEqual([]);
  await device.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: true });
  await page.getByRole("button", { name: "Use a passkey" }).click();
  await page.waitForURL("**/organizer");

  // Another phone, signed in with a code.
  await run(
    AWARDS,
    "insert into session (id, token, user_id, expires_at) values ('e2e-lost-phone', 'e2e-lost-phone', 'e2e-organizer', now() + interval '1 day')",
  );
  await page.goto("/organizer/more");
  await page.getByRole("button", { name: /^Remove / }).click();
  await page.getByRole("button", { name: /^Yes, remove / }).click();
  await expect(page.getByText("Passkey removed.")).toBeVisible();
  expect(await saved()).toHaveLength(0);
  expect(await run(AWARDS, "select 1 from session where id = 'e2e-lost-phone'")).toHaveLength(0);

  // The device still holds its half, and it no longer opens anything.
  await page.context().clearCookies();
  asked.length = 0;
  await page.goto("/organizer/sign-in");
  await expect(page.getByRole("alert").filter({ hasText: "That passkey did not work." })).toBeVisible();
  expect(asked).toHaveLength(1);
  // Refused once, it is not opened unasked again.
  await page.reload();
  await expect(page.getByRole("button", { name: "Use a passkey" })).toBeEnabled();
  await page.waitForLoadState("networkidle");
  expect(asked).toHaveLength(1);
});

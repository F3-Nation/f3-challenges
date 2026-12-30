import { defineConfig, devices } from "@playwright/test";
import { newRun } from "./tests/helpers/run-database";

// The workers load this file too, and inherit the name set here first.
process.env.E2E_RUN ??= newRun();

// Browser tests on a production build (npm run test:e2e). One worker, so one
// browser and one server run at a time.
const viewport = { width: 390, height: 844 };
// Behind UTC, like the PAX's phones, so a date read in the wrong zone shows a day early.
const timezoneId = "America/Chicago";

export default defineConfig({
  testDir: "tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  use: { trace: "off", screenshot: "off", video: "off" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport, timezoneId } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport, timezoneId } },
  ],
});

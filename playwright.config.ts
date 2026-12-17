import { defineConfig, devices } from "@playwright/test";

// Browser tests on a production build (npm run test:e2e). One worker, so one
// browser and one server run at a time.
const viewport = { width: 390, height: 844 };

export default defineConfig({
  testDir: "tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  use: { trace: "off", screenshot: "off", video: "off" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport } },
  ],
});

import { defineConfig } from "vitest/config";

// A database of this run's own. tests/helpers/run-database.ts drops it by this name.
const url = (process.env.TEST_DATABASE_URL ??= `postgresql://postgres:postgres@localhost:5432/f3_challenges_run_${crypto.randomUUID().slice(0, 8)}_test`);

export default defineConfig({
  resolve: { alias: { "@": import.meta.dirname } },
  test: {
    include: ["tests/**/*.test.ts"],
    globalSetup: ["tests/global-setup.ts"],
    fileParallelism: false,
    // A cold import or a child process can pass the default 5 s on a busy machine.
    testTimeout: 20_000,
    env: { DATABASE_URL: url, TEST_DATABASE_URL: url },
  },
});

import { defineConfig } from "@playwright/test";

const ci = Boolean(process.env.CI);

// The real app, a stand-in Cursor agent and real processes (tests/e2e/support/deskpet.ts).
export default defineConfig({
  testDir: "./specs",
  outputDir: "./test-results",
  // Each test owns real windows and processes, so they run one at a time.
  fullyParallel: false,
  workers: 1,
  // A test that only passes on a second try is flaky; it should be seen, not hidden.
  retries: 0,
  forbidOnly: ci,
  timeout: 90_000,
  reporter: ci
    ? [["list"], ["github"], ["html", { outputFolder: "./playwright-report", open: "never" }]]
    : [["list"], ["html", { outputFolder: "./playwright-report", open: "never" }]],
  expect: { timeout: 15_000 },
  use: { trace: "retain-on-failure" },
});

import { defineConfig } from "@playwright/test";

const ci = Boolean(process.env.CI);

// Baselines are reviewed files in the repository. CI compares against them and never writes one,
// whatever flag it is given (docs/VISUAL_TESTING.md).
if (ci && process.argv.some((arg) => arg === "-u" || arg.startsWith("--update-snapshots"))) {
  throw new Error("Visual baselines are never updated in CI. Update them locally and commit the reviewed images.");
}

export default defineConfig({
  testDir: "./specs",
  outputDir: "./test-results",
  // One flat, named set of baselines per platform: tests/visual/__screenshots__/win32/<name>.png
  snapshotPathTemplate: "{testDir}/../__screenshots__/{platform}/{arg}{ext}",
  // Each test owns real windows at a fixed place on the desktop, so they run one at a time.
  fullyParallel: false,
  workers: 1,
  // A visual test that only passes on a second try is a flaky test; it should be seen, not hidden.
  retries: 0,
  forbidOnly: ci,
  timeout: 60_000,
  updateSnapshots: ci ? "none" : "missing",
  reporter: ci
    ? [["list"], ["github"], ["html", { outputFolder: "./playwright-report", open: "never" }]]
    : [["list"], ["html", { outputFolder: "./playwright-report", open: "never" }]],
  expect: {
    timeout: 10_000,
    toHaveScreenshot: {
      // CSS and JS-driven motion is already off (reduced motion); this also ends any transition.
      animations: "disabled",
      caret: "hide",
      scale: "css",
      // Strict on purpose. DeskPet's borders are faint: at Playwright's default per-pixel
      // tolerance (0.2) a hairline that moves, or a line colour that changes, is not seen at all
      // (specs/regression-canary.spec.ts fails if this is loosened that far). 0.05 still sees
      // them, and no pixel may differ beyond it. The harness renders in software at a fixed scale
      // with grayscale text, so identical input gives identical pixels.
      threshold: 0.05,
      maxDiffPixels: 0,
    },
  },
});

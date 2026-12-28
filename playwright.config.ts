import { defineConfig } from "@playwright/test";

// The journeys in e2e/: the built app in real browsers, as a person uses it. See e2e/README.md.
export default defineConfig({
  testDir: "e2e/journeys",
  outputDir: "e2e/.results",
  preserveOutput: "failures-only",
  globalSetup: "./e2e/support/builds.ts",
  fullyParallel: true,
  // Each device is a browser of its own, and a journey has up to three.
  workers: process.env.CI ? 2 : 3,
  // A journey is long on purpose: the longest take over a minute alone, and twice that on a busy machine.
  // A step that waits for something that never comes gives up after ten seconds.
  timeout: 300_000,
  expect: { timeout: 10_000 },
  // A test that passes only on a second try has failed.
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["list"], ["html", { outputFolder: "e2e/.report", open: "never" }]] : "list",
});

import { defineConfig, devices } from "@playwright/test";

// The end-to-end tests of the site: the built site (dist/), served by VitePress's preview server on localhost, in
// Chromium, in the light and the dark theme. Run them with `pnpm e2e` at the root, which builds the site first.

export const PORT = 4701;

// Playwright stops its servers when it is interrupted (SIGINT), not when it is told to end (SIGTERM), as by turbo
// cancelling a task or a script stopping the run: then its servers would outlive it and keep their ports. Its main
// process takes the one for the other; its workers, which read this file too, are left alone.
if (process.env.TEST_WORKER_INDEX === undefined) {
  process.once("SIGTERM", () => process.kill(process.pid, "SIGINT"));
}

export default defineConfig({
  testDir: ".",
  outputDir: "../test-results",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // In the CI, a test that fails runs once more: Playwright names it among the unstable ones when it then passes
  // (docs/adr/0060).
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"]] : [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: `http://localhost:${String(PORT)}`,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "light", use: { colorScheme: "light" } },
    { name: "dark", use: { colorScheme: "dark" } },
  ],
  webServer: {
    // The shell gives its place to the server (exec), which ends with Playwright, even killed
    // (apps/web/e2e/while-parent-lives.ts): no port stays taken.
    command: `exec node --import ../web/e2e/while-parent-lives.ts node_modules/vitepress/bin/vitepress.js preview --port ${String(PORT)} --strictPort`,
    cwd: "..",
    url: `http://localhost:${String(PORT)}/`,
    reuseExistingServer: false,
    stdout: "ignore",
    stderr: "pipe",
  },
});

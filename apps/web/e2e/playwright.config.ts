import { defineConfig, devices } from "@playwright/test";

import { refuseTakenPorts } from "./ports.ts";
import { languagesOf, serverOf, startsItsServers, stopServersOnTerm, SUITES } from "./settings.ts";

// End-to-end tests of the interface: the built server (apps/server/dist) serving the built interface (dist/, or
// dist-gallery/ for the gallery of the kit), in Chromium with a virtual authenticator, once in English and once in
// French; the suites that open each screen run in every language of the interface. Each suite and each language has
// its own server and its own empty tool data, on localhost, where WebAuthn works over plain HTTP.
// Run them with `pnpm e2e` at the root, which builds what they need first.

stopServersOnTerm();

const config = defineConfig({
  testDir: ".",
  outputDir: "../test-results",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI ? [["list"], ["github"]] : [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    trace: "retain-on-failure",
  },
  projects: SUITES.flatMap((suite) =>
    languagesOf(suite).map((language) => ({
      name: `${suite.prefix}${language.name}`,
      testMatch: suite.file,
      use: { locale: language.locale, baseURL: `http://localhost:${String(language.port + suite.portOffset)}` },
    })),
  ),
  webServer: SUITES.filter((suite) => !startsItsServers(suite)).flatMap((suite) =>
    languagesOf(suite).map((language) => {
      const { args, env, data } = serverOf(`${suite.prefix}${language.name}`);
      return {
        // A fresh tool data for each run: the server creates the folder. The shell gives its place to the server
        // (exec), which ends with Playwright.
        command: `rm -rf ${data} && exec node ${args.join(" ")}`,
        cwd: "..",
        url: `http://localhost:${String(language.port + suite.portOffset)}/api/status`,
        reuseExistingServer: false,
        stdout: "ignore" as const,
        stderr: "pipe" as const,
        env,
      };
    }),
  ),
});

// Another program on the port of a server ends the run here, before Playwright starts the first one (e2e/ports.ts).
await refuseTakenPorts(
  config,
  SUITES.filter(startsItsServers).flatMap((suite) => languagesOf(suite).map(({ port }) => port + suite.portOffset)),
);

export default config;

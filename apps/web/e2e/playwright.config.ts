import { defineConfig, devices } from "@playwright/test";

import { refuseTakenPorts } from "./ports.ts";
import { projectsOfRun, RESULTS, serverOf, stopServersOnTerm } from "./settings.ts";

// End-to-end tests of the interface: the built server (apps/server/dist) serving the built interface (dist/, or
// dist-gallery/ for the gallery of the kit), in Chromium with a virtual authenticator, once in English and once in
// French; the suites that open each screen run in every language of the interface. Each suite and each language has
// its own server and its own empty tool data, on localhost, where WebAuthn works over plain HTTP.
// Run them with `pnpm e2e` at the root, which builds what they need first, or some of them alone (e2e/run.ts).

stopServersOnTerm();

const projects = projectsOfRun();

const config = defineConfig({
  testDir: ".",
  outputDir: "../test-results",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  // The tests of a suite follow one another on one server: e2e/run.ts runs the whole project again, on a new one.
  retries: 0,
  reporter: [
    ["list"],
    ["json", { outputFile: `../${RESULTS}` }],
    ...(process.env.CI ? [["github"] satisfies [string]] : []),
  ],
  use: {
    ...devices["Desktop Chrome"],
    trace: "retain-on-failure",
  },
  projects: projects.map(({ name, file, locale, port }) => ({
    name,
    testMatch: file,
    use: { locale, baseURL: `http://localhost:${String(port)}` },
  })),
  webServer: projects
    .filter(({ startedByTests }) => !startedByTests)
    .map(({ name, port }) => {
      const { args, env, data } = serverOf(name);
      return {
        // A fresh tool data for each run: the server creates the folder. The shell gives its place to the server
        // (exec), which ends with Playwright.
        command: `rm -rf ${data} && exec node ${args.join(" ")}`,
        cwd: "..",
        url: `http://localhost:${String(port)}/api/status`,
        reuseExistingServer: false,
        stdout: "ignore" as const,
        stderr: "pipe" as const,
        env,
      };
    }),
});

// Another program on the port of a server ends the run here, before Playwright starts the first one (e2e/ports.ts).
await refuseTakenPorts(
  config,
  projects.filter(({ startedByTests }) => startedByTests).map(({ port }) => port),
);

export default config;

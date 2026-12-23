import { defineConfig, devices } from "@playwright/test";

import { refuseTakenPorts } from "./ports.ts";
import { EVERY_LANGUAGE, PLATFORM_KEY, SETUP_TOKEN, stopServersOnTerm } from "./settings.ts";

// The screenshots of the public site (e2e/screenshots.spec.ts), apart from the end-to-end tests: the built server's
// development entry (dist-e2e/e2e.js, a fake platform and a fake agent) in the scene made for them
// (PITRUS_E2E_SCENE=screenshots), serving the built interface, one server per language. Run them with
// `pnpm screenshots` at the root, which builds what they need first; they write the pictures into the site's public
// folder, or into PITRUS_SCREENS_DIR.

// Apart from the suites of settings.ts, whose offsets go by tens.
const PORT_OFFSET = 200;

stopServersOnTerm();

const config = defineConfig({
  testDir: ".",
  testMatch: "screenshots.spec.ts",
  outputDir: "../test-results/screenshots",
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    trace: "retain-on-failure",
  },
  projects: EVERY_LANGUAGE.map((language) => ({
    name: language.name,
    use: {
      locale: language.locale,
      baseURL: `http://localhost:${String(language.port + PORT_OFFSET)}`,
    },
  })),
  webServer: EVERY_LANGUAGE.map((language) => {
    const port = language.port + PORT_OFFSET;
    const data = `e2e/.data/screenshots-${language.name}`;
    return {
      // The shell gives its place to the server (exec), which ends with Playwright: no port stays taken.
      command: `rm -rf ${data} && exec node --import ./e2e/while-parent-lives.ts ../server/dist-e2e/e2e.js`,
      cwd: "..",
      url: `http://localhost:${String(port)}/api/status`,
      reuseExistingServer: false,
      stdout: "ignore" as const,
      stderr: "pipe" as const,
      env: {
        PITRUS_ORIGIN: `http://localhost:${String(port)}`,
        PITRUS_HOST: "127.0.0.1",
        PITRUS_PORT: String(port),
        PITRUS_DATABASE: `${data}/pitrus.sqlite`,
        PITRUS_SETUP_TOKEN: SETUP_TOKEN,
        PITRUS_WEB_ROOT: "dist",
        PITRUS_AGENT_IMAGE: "registry.example.invalid/pitrus/agent:e2e",
        PITRUS_E2E_PLATFORM_KEY: PLATFORM_KEY,
        PITRUS_E2E_SCENE: "screenshots",
      },
    };
  }),
});

// Another program on the port of a server ends the run here, before Playwright starts the first one (e2e/ports.ts).
await refuseTakenPorts(config);

export default config;

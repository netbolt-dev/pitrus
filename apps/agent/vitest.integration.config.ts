// The integration tests: the agent against PostgreSQL 15 to 19 and Garage in Docker, through Testcontainers, the
// agent in a process of its own. Minutes long, so outside `pnpm check`: `pnpm --filter @pitrus/agent
// test:integration`, which builds the agent first. One file per version, run in parallel. Testcontainers' reaper
// (Ryuk) is off, so that no image but the pinned ones is pulled: each suite removes what it started, and the global
// setup (test/global-setup.ts) sweeps what the run left, and before it what a crashed run left long ago.
import { defineConfig } from "vitest/config";

import { limits } from "../../vitest.shared.js";

export default defineConfig({
  test: {
    ...limits,
    include: ["test/**/*.integration.test.ts"],
    env: { TESTCONTAINERS_RYUK_DISABLED: "true" },
    globalSetup: ["test/global-setup.ts"],
    testTimeout: 900_000,
    hookTimeout: 600_000,
    maxWorkers: 5,
  },
});

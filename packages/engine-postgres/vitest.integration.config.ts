// The integration tests: the engine against PostgreSQL 15 to 19 in Docker, through Testcontainers, and 17 again on the
// Alpine, PostGIS, pgvector and TimescaleDB images. Minutes long, so outside `pnpm check`: `pnpm --filter @pitrus/engine-postgres
// test:integration`. One file per image, run in parallel. Testcontainers' reaper (Ryuk) is off, so that no image but
// the PostgreSQL ones of test/images.ts is pulled: each suite removes what it started, and the global setup
// (test/global-setup.ts) sweeps what the run left, and before it what a crashed run left long ago.
import { defineConfig } from "vitest/config";

import { limits } from "../../vitest.shared.js";

export default defineConfig({
  test: {
    ...limits,
    include: ["test/**/*.integration.test.ts"],
    env: { TESTCONTAINERS_RYUK_DISABLED: "true" },
    globalSetup: ["test/global-setup.ts"],
    testTimeout: 300_000,
    hookTimeout: 600_000,
    maxWorkers: 6,
  },
});

// The integration tests: the backup of the tool data and its restore on a new installation, against Garage in Docker
// through Testcontainers (docs/adr/0032). Outside `pnpm check`: `pnpm --filter @pitrus/server test:integration`.
// Testcontainers' reaper (Ryuk) is off: the suite removes what it started, and the global setup sweeps what a crashed
// run left.
import { defineConfig } from "vitest/config";

import { limits } from "../../vitest.shared.js";

export default defineConfig({
  test: {
    ...limits,
    include: ["test/**/*.integration.test.ts"],
    env: { TESTCONTAINERS_RYUK_DISABLED: "true" },
    globalSetup: ["test/global-setup.ts"],
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
});

// The integration tests: the contract of the object storage port against an S3-compatible server in Docker
// (Garage, through Testcontainers), the keys and the bucket's settings against SeaweedFS, whose keys can be limited
// (docs/adr/0035), and both against a real bucket when its variables are given. Outside `pnpm check`:
// `pnpm --filter @pitrus/storage-s3 test:integration`. Testcontainers' reaper (Ryuk) is off: the suite removes what
// it started, and the global setup sweeps what a crashed run left.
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

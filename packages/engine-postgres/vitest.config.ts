// The unit tests, part of `pnpm check`. The integration tests (test/*.integration.test.ts) run with Docker, apart:
// `pnpm --filter @pitrus/engine-postgres test:integration` (vitest.integration.config.ts).
import { defineConfig } from "vitest/config";

import { limits } from "../../vitest.shared.js";

export default defineConfig({
  test: {
    ...limits,
    include: ["src/**/*.test.ts"],
  },
});

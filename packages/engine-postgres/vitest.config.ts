// The unit tests, part of `pnpm check`. The integration tests (test/*.integration.test.ts) run with Docker, apart:
// `pnpm --filter @pitrus/engine-postgres test:integration` (vitest.integration.config.ts).
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
  },
});

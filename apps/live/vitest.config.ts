// The unit tests, part of `pnpm check`. What runs on the test Dokploy is in live/ (vitest.live.config.ts), apart.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
  },
});

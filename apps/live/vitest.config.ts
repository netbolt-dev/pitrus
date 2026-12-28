// The unit tests, part of `pnpm check`. What runs on the test Dokploy is in live/ (vitest.live.config.ts), apart.
import { defineConfig } from "vitest/config";

import { limits } from "../../vitest.shared.js";

export default defineConfig({
  test: {
    ...limits,
    include: ["src/**/*.test.ts"],
  },
});

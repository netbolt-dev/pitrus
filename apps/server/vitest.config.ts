// The unit tests of the server, in memory. The tests against a real bucket are in vitest.integration.config.ts.
import { defineConfig } from "vitest/config";

import { limits } from "../../vitest.shared.js";

export default defineConfig({
  test: {
    ...limits,
    include: ["src/**/*.test.ts"],
  },
});

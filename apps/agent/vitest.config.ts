// The tests of `pnpm check`: the integration tests, minutes long, run apart (vitest.integration.config.ts).
import { configDefaults, defineConfig } from "vitest/config";

import { limits } from "../../vitest.shared.js";

export default defineConfig({
  test: {
    ...limits,
    exclude: [...configDefaults.exclude, "test/**/*.integration.test.ts"],
    // The test of the outbox's memory reads the memory held after a collection.
    execArgv: ["--expose-gc"],
  },
});

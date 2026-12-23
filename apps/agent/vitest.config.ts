// The tests of `pnpm check`: the integration tests, minutes long, run apart (vitest.integration.config.ts).
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "test/**/*.integration.test.ts"],
    // The test of the outbox's memory reads the memory held after a collection.
    execArgv: ["--expose-gc"],
  },
});

// The unit tests of the server, in memory. The tests against a real bucket are in vitest.integration.config.ts.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
  },
});

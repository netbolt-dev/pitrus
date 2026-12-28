// The unit tests: the signature against the published example of AWS, and the adapter against an S3 server faked in
// memory. The tests against a real server are in vitest.integration.config.ts.
import { defineConfig } from "vitest/config";

import { limits } from "../../vitest.shared.js";

export default defineConfig({
  test: {
    ...limits,
    include: ["src/**/*.test.ts"],
  },
});

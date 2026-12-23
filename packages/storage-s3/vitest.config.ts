// The unit tests: the signature against the published example of AWS, and the adapter against an S3 server faked in
// memory. The tests against a real server are in vitest.integration.config.ts.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
  },
});

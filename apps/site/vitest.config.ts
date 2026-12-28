import { defineConfig } from "vitest/config";

import { limits } from "../../vitest.shared.js";

// The unit tests of the site: its Markdown, its tokens, the rules of its translations. The end-to-end tests (e2e/)
// run in Playwright, against the built site.
export default defineConfig({
  test: {
    ...limits,
    include: ["test/**/*.test.ts"],
  },
});

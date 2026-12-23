import { defineConfig } from "vitest/config";

// The unit tests of the site: its Markdown, its tokens, the rules of its translations. The end-to-end tests (e2e/)
// run in Playwright, against the built site.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
  },
});

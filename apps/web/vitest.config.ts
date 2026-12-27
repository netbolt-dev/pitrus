// The unit tests, with the plugins and the constants of the build. Apart from vite.config.ts, which the image of the
// interface builds with, without the files of the root that only the tests need.
import { defineConfig, mergeConfig } from "vitest/config";

import { limits } from "../../vitest.shared.ts";
import viteConfig from "./vite.config.ts";

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      ...limits,
      include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    },
  }),
);

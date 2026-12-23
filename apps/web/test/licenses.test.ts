import { describe, expect, it } from "vitest";

import { bundledSources, packageRoot } from "../build/licenses.ts";

// The notices of the bundled packages (build/licenses.ts): which modules of the build count, and which package each
// belongs to. The file itself is checked in the built interface, by the end-to-end tests.

describe("packageRoot", () => {
  it("finds the package of a module, scoped or not, through pnpm's folders", () => {
    expect(packageRoot("/w/node_modules/.pnpm/reka-ui@2.12.0/node_modules/reka-ui/dist/index.js")).toBe(
      "/w/node_modules/.pnpm/reka-ui@2.12.0/node_modules/reka-ui",
    );
    expect(packageRoot("/w/apps/web/node_modules/@fontsource-variable/geist/files/geist.woff2?url")).toBe(
      "/w/apps/web/node_modules/@fontsource-variable/geist",
    );
    expect(packageRoot("\0/w/node_modules/vue/dist/vue.runtime.esm-bundler.js")).toBe("/w/node_modules/vue");
  });

  it("leaves out the code of the repository", () => {
    expect(packageRoot("/w/apps/web/src/main.ts")).toBeUndefined();
    expect(packageRoot("/w/packages/core/dist/index.js")).toBeUndefined();
  });
});

describe("bundledSources", () => {
  it("keeps the modules that left code in a chunk, and the files of the assets", () => {
    expect(
      bundledSources([
        {
          type: "chunk",
          modules: {
            "/w/node_modules/@vue/runtime-core/dist/runtime-core.esm-bundler.js": { renderedLength: 120 },
            "/w/node_modules/@vue/devtools-api/lib/esm/index.js": { renderedLength: 0 },
            "/w/node_modules/vue/dist/vue.runtime.esm-bundler.js": { renderedLength: 0 },
          },
        },
        { type: "asset", originalFileNames: ["/w/node_modules/@fontsource-variable/geist/files/geist.woff2"] },
      ]),
    ).toEqual([
      "/w/node_modules/@vue/runtime-core/dist/runtime-core.esm-bundler.js",
      "/w/node_modules/@fontsource-variable/geist/files/geist.woff2",
    ]);
  });
});

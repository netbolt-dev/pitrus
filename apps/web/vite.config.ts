import { readFileSync } from "node:fs";

import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

import { thirdPartyLicenses } from "./build/licenses.ts";

/**
 * An address of the project, its website or its repository, read from the one place that names it
 * (apps/site/.vitepress/site.ts, docs/adr/0051) as text, the way the site reads the interface's stylesheet: no program
 * imports another.
 */
function projectUrl(name: "SITE_URL" | "REPOSITORY_URL"): string {
  const source = readFileSync(new URL("../site/.vitepress/site.ts", import.meta.url), "utf8");
  const found = new RegExp(`export const ${name} = "(https://[^"]+)";`, "u").exec(source)?.[1];
  if (found === undefined) throw new Error(`apps/site/.vitepress/site.ts no longer exports ${name} as a string.`);
  return found;
}

export default defineConfig({
  // The notices of the bundled packages go into dist/ with the interface (build/licenses.ts).
  plugins: [vue(), thirdPartyLicenses()],
  define: {
    // vue-i18n compiles messages without eval (CSP), with the Composition API only.
    __VUE_I18N_FULL_INSTALL__: false,
    __VUE_I18N_LEGACY_API__: false,
    __INTLIFY_PROD_DEVTOOLS__: false,
    __VUE_PROD_DEVTOOLS__: false,
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false,
    // The addresses of the project's website and of its repository, from the one place that names them (docs/adr/0051):
    // the screens link to the guides, and to the notes of a version (docs/adr/0058).
    __PITRUS_SITE_URL__: JSON.stringify(projectUrl("SITE_URL")),
    __PITRUS_REPOSITORY_URL__: JSON.stringify(projectUrl("REPOSITORY_URL")),
  },
  build: {
    // Small assets stay files: the content security policy allows images from the origin and data: URLs only.
    assetsInlineLimit: 0,
    // The server serves dist/ as it is; source maps are not published.
    sourcemap: false,
  },
  // `pnpm dev`: the server runs apart, with PITRUS_ORIGIN=http://localhost:5173, and Vite passes it the API.
  server: {
    proxy: { "/api": "http://localhost:3000" },
  },
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
  },
});

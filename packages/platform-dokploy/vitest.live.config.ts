// The live tests: the adapter against the test Dokploy, with the member's key. Never in
// `pnpm check` nor in the CI: they need the access of the .env file of the main checkout, and take minutes.
//   pnpm --filter @pitrus/platform-dokploy live           every live test, then the clean-up and its proof
//   pnpm --filter @pitrus/platform-dokploy live:prepare   only the test project and the member's access
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["live/**/*.live.ts"],
    globalSetup: ["live/global-setup.ts"],
    fileParallelism: false,
    reporters: ["verbose"],
    testTimeout: 1_800_000,
    hookTimeout: 1_800_000,
  },
});

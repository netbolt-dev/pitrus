import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { answer, EVERY_TEST, readWorkspace, testsNeeded, type TestsNeeded } from "./tests-needed.js";

const workspace = readWorkspace(fileURLToPath(new URL("../../..", import.meta.url)));
const needed = (...paths: string[]): TestsNeeded => testsNeeded(paths, workspace);
/** The names of the tests a change runs. */
const ran = (...paths: string[]): string[] => {
  const { web, site, storage, engine, agent } = needed(...paths);
  return Object.entries({
    web: web.length > 0,
    site,
    storage,
    engine: engine.shards.length > 0,
    agent: agent.length > 0,
  })
    .filter(([, runs]) => runs)
    .map(([name]) => name);
};

describe("the long tests of a pull request", () => {
  it("runs none for the documentation, the development tools and the unit tests", () => {
    expect(
      ran(
        "docs/architecture.md",
        "docs/adr/0060-run-the-long-tests-a-change-needs.md",
        "README.md",
        "AGENTS.md",
        "LICENSE",
        "catalog/dokploy/README.md",
        "prototype/README.md",
        "apps/live/src/journeys.ts",
        "apps/restore-cli/src/main.ts",
        "apps/server/src/keys/keys.test.ts",
        "apps/web/test/licenses.test.ts",
        "packages/core/src/restore/window.test.ts",
        ".github/workflows/release.yml",
        ".github/renovate.json5",
      ),
    ).toEqual([]);
  });

  it("runs those of the interface for a screen, its tests, the server and what the server is built on", () => {
    expect(ran("apps/web/src/views/ProtectView.vue")).toEqual(["web"]);
    expect(ran("apps/web/e2e/keys.spec.ts")).toEqual(["web"]);
    expect(ran("apps/server/src/main.ts")).toEqual(["web"]);
    expect(ran("packages/platform-dokploy/src/client.ts")).toEqual(["web"]);
  });

  it("runs those of the website for its pages, and for what it shows from elsewhere", () => {
    expect(ran("apps/site/src/fr/index.md")).toEqual(["site"]);
    expect(ran("docs/guides/install.md")).toEqual(["site"]);
    expect(ran("CHANGELOG.md")).toEqual(["site"]);
    expect(ran("apps/web/src/style.css")).toEqual(["web", "site"]);
    expect(ran("docs/logo/pitrus.svg")).toEqual(["web", "site"]);
  });

  it("runs those of all that is built on a package", () => {
    expect(ran("packages/core/src/restore/window.ts")).toEqual(["web", "storage", "engine", "agent"]);
    expect(ran("packages/engine-postgres/src/capture.ts")).toEqual(["web", "engine", "agent"]);
    expect(ran("packages/storage-s3/src/client.ts")).toEqual(["web", "storage", "agent"]);
    expect(ran("apps/agent/src/agent.ts")).toEqual(["agent"]);
  });

  it("runs the integration tests of a package for a change of them, and not those built on it", () => {
    expect(ran("packages/storage-s3/test/garage.integration.test.ts")).toEqual(["storage"]);
    expect(ran("packages/engine-postgres/test/suite.ts")).toEqual(["engine"]);
  });

  it("runs all of them for a file that every package goes through, or that nobody foresaw", () => {
    for (const path of ["pnpm-lock.yaml", ".nvmrc", "scripts/turbo.sh", "package.json", "some-new-file"]) {
      expect(ran(path), path).toEqual(["web", "site", "storage", "engine", "agent"]);
    }
  });

  it("tests PostgreSQL 15 and 19, and every version once their tests or the CI change", () => {
    expect(needed("packages/engine-postgres/src/capture.ts").engine.files).toBe(
      "15.integration 19.integration sanitize",
    );
    expect(needed("packages/engine-postgres/src/capture.ts").agent).toEqual(["postgres-15 postgres-19 restore-fetch"]);
    expect(needed("packages/engine-postgres/test/images.ts").engine).toEqual(EVERY_TEST.engine);
    expect(needed("apps/agent/test/suite.ts").agent).toEqual(EVERY_TEST.agent);
    expect(needed("docs/architecture.md", ".github/workflows/ci.yml")).toEqual(EVERY_TEST);
  });

  it("plays the failures of the agent, ten minutes long, for a change of the agent itself", () => {
    expect(needed("apps/agent/src/agent.ts").agent).toEqual(["postgres-15 postgres-19 restore-fetch", "failures"]);
  });

  it("says what runs", () => {
    const said = answer(needed("packages/engine-postgres/src/capture.ts"), "those of what the pull request touches");
    expect(said).toContain("| PostgreSQL engine | yes: PostgreSQL 15 and 19 |");
    expect(said).toContain("| Website, end to end | no |");
    expect(answer(EVERY_TEST, "all of them")).toContain("| Agent | yes: PostgreSQL 15 to 19 |");
  });
});

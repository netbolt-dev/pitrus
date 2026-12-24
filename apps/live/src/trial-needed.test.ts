import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { answer, asksForTrial, type Change, goneThrough } from "./trial-needed.js";

const changed = (path: string, before: string | undefined = "a", after: string | undefined = "b"): Change => ({
  path,
  before,
  after,
});

describe("the trial of a release", () => {
  it("asks for none when only screens, the website, texts, tests or tools changed", () => {
    const paths = [
      "apps/web/src/kit/UiDialog.vue",
      "apps/web/src/i18n/fr.ts",
      "apps/web/e2e/kit.spec.ts",
      "apps/site/src/fr/guides/install.md",
      "apps/live/src/journeys.ts",
      "apps/restore-cli/src/main.ts",
      "apps/agent/test/images.ts",
      "apps/server/src/e2e.ts",
      "apps/server/src/keys/keys.test-support.ts",
      "packages/core/src/restore/window.test.ts",
      "packages/platform-dokploy/live/contract.live.ts",
      "catalog/dokploy/README.md",
      "docs/architecture.md",
      ".github/workflows/ci.yml",
      "pnpm-lock.yaml",
      "package.json",
    ];
    expect(asksForTrial(paths.map((path) => changed(path)))).toEqual([]);
  });

  it("asks for one when something a backup or a restore goes through changed", () => {
    const paths = [
      "packages/core/src/restore/window.ts",
      "packages/engine-postgres/src/copy-back.ts",
      "packages/platform-dokploy/src/generated/routes.ts",
      "packages/storage-s3/src/index.ts",
      "apps/agent/Dockerfile",
      "apps/server/drizzle/20261220232301_switchovers/migration.sql",
      "apps/web/src/keys/sealing.ts",
      "catalog/dokploy/blueprints/pitrus/template.toml",
    ];
    expect(asksForTrial(paths.map((path) => changed(path)))).toEqual(paths);
  });

  it("counts a file added and a file deleted", () => {
    const path = "packages/core/src/empty.ts";
    expect(asksForTrial([{ path, before: undefined, after: "" }])).toEqual([path]);
    expect(asksForTrial([{ path, before: "", after: undefined }])).toEqual([path]);
  });

  it("lets a release write its version in the template, and nothing else", () => {
    const compose = (version: string, port: string): string =>
      `# Pitrus\nservices:\n  pitrus:\n    image: ghcr.io/netbolt-dev/pitrus-server:${version}\n    expose: ["${port}"]\n`;
    const path = "catalog/dokploy/blueprints/pitrus/docker-compose.yml";
    const released = changed(path, compose("1.0.0@sha256:aa", "3000"), compose("1.0.1@sha256:bb", "3000"));
    expect(asksForTrial([released])).toEqual([]);
    expect(asksForTrial([changed(path, compose("1.0.0", "3000"), compose("1.0.0", "3001"))])).toEqual([path]);
    const meta = "catalog/dokploy/blueprints/pitrus/meta.json";
    expect(asksForTrial([changed(meta, '{\n  "version": "1.0.0",\n}', '{\n  "version": "1.0.1",\n}')])).toEqual([]);
  });

  it("counts the dependencies an installation runs, not those of the tests", () => {
    const path = "apps/server/package.json";
    const manifest = (nest: string, testing: string): string =>
      JSON.stringify({ dependencies: { nest }, devDependencies: { testing } });
    expect(asksForTrial([changed(path, manifest("1", "1"), manifest("1", "2"))])).toEqual([]);
    expect(asksForTrial([changed(path, manifest("1", "1"), manifest("2", "1"))])).toEqual([path]);
  });

  it("knows each folder of the workspace: a new one is sorted here first", () => {
    const folders = (parent: string): string[] =>
      readdirSync(fileURLToPath(new URL(`../../../${parent}/`, import.meta.url)), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    const [asks, never] = [
      ["agent", "server"],
      ["live", "restore-cli", "site", "web"],
    ];
    expect(folders("apps").sort()).toEqual([...asks, ...never].sort());
    for (const app of asks) expect(goneThrough(`apps/${app}/src/main.ts`)).toBe(true);
    for (const app of never) expect(goneThrough(`apps/${app}/src/main.ts`)).toBe(false);
    for (const name of folders("packages")) expect(goneThrough(`packages/${name}/src/index.ts`)).toBe(true);
  });

  it("names the command, with the switchovers only when their code changed", () => {
    expect(answer("v1.0.0", [])).toContain("the CI is enough");
    expect(answer("v1.0.0", ["apps/agent/src/main.ts"])).toContain("PITRUS_LIVE_ONLY=restore pnpm");
    expect(answer("v1.0.0", ["packages/core/src/procedures/repoint.ts"])).toContain(
      "PITRUS_LIVE_ONLY=restore,copy-back,repoint pnpm",
    );
  });

  it("names the first files, and counts the others", () => {
    const files = Array.from({ length: 20 }, (_, index) => `packages/core/src/${String(index)}.ts`);
    const text = answer("v1.0.0", files);
    expect(text).toContain("packages/core/src/14.ts");
    expect(text).not.toContain("packages/core/src/15.ts");
    expect(text).toContain("and 5 more");
  });
});

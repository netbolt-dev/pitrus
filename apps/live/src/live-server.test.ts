// Every service a tool deploys follows PITRUS_LIVE_SERVER (docs/adr/0019): each creation of a service goes through
// `requireLiveServer`, which refuses Dokploy's own server while the variable names another. This holds for every tool
// at once, the live tests of the Dokploy adapter included: their sources are read, and each creation of a service must
// sit beside that check.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { LiveClient } from "./access.js";
import { deployCompose } from "./compose.js";
import { createDatabase } from "./databases.js";
import { requireLiveServer } from "./server.js";

/** The routes of Dokploy that create a service, which runs on a server. */
const CREATIONS = /\.post\(\s*"(compose|application|postgres|mysql|mariadb|mongo|redis|libsql)\.create"/gu;

/**
 * The sources of the tools, the tests left out: those of `apps/live`, and the live tests of the Dokploy adapter, read
 * as files, never imported.
 */
function toolSources(): { readonly file: string; readonly text: string }[] {
  const repository = join(import.meta.dirname, "..", "..", "..");
  return ["apps/live/src", "apps/live/live", "packages/platform-dokploy/live"].flatMap((folder) =>
    readdirSync(join(repository, folder))
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map((name) => ({ file: `${folder}/${name}`, text: readFileSync(join(repository, folder, name), "utf8") })),
  );
}

/** A client that fails the test at its first call. */
const untouched = new Proxy(
  {},
  {
    get: () => () => {
      throw new Error("The client was called.");
    },
  },
) as unknown as LiveClient;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the server of the services the tools deploy", () => {
  it("is refused when it is Dokploy's own while PITRUS_LIVE_SERVER names another", () => {
    expect(() => {
      requireLiveServer(undefined, "The service s27-probe", { PITRUS_LIVE_SERVER: "second" });
    }).toThrow(/^The service s27-probe would go on Dokploy's own server/u);
    expect(() => {
      requireLiveServer("server-1", "The service s27-probe", { PITRUS_LIVE_SERVER: "second" });
    }).not.toThrow();
    expect(() => {
      requireLiveServer(undefined, "The service s27-probe", {});
    }).not.toThrow();
  });

  it("is checked by the creations of the tools before they call Dokploy", async () => {
    vi.stubEnv("PITRUS_LIVE_SERVER", "second");
    await expect(
      deployCompose(untouched, { environmentId: "e", name: "s27-probe", description: "d", composeFile: "" }),
    ).rejects.toThrow(/would go on Dokploy's own server/u);
    await expect(
      createDatabase(untouched, untouched, { environmentId: "e", name: "s27-db-17", version: 17 }),
    ).rejects.toThrow(/would go on Dokploy's own server/u);
  });

  it("is checked beside every creation of a service in the tools' sources", () => {
    const unchecked = toolSources().flatMap(({ file, text }) => {
      const creations = [...text.matchAll(CREATIONS)].length;
      const checks = [...text.matchAll(/requireLiveServer\(/gu)].length;
      return creations > checks ? [`${file}: ${String(creations)} creation(s), ${String(checks)} check(s)`] : [];
    });
    expect(unchecked).toEqual([]);
    // The test reads what it should: the creations of compose services, databases and builds are found.
    const found = toolSources().filter(({ text }) => [...text.matchAll(CREATIONS)].length > 0);
    expect(found.map(({ file }) => file).sort()).toEqual(
      [
        "apps/live/src/by-hand.ts",
        "apps/live/src/compose.ts",
        "apps/live/src/databases.ts",
        "apps/live/src/image.ts",
        "apps/live/src/installation.ts",
        "apps/live/src/large-database.ts",
        "packages/platform-dokploy/live/fixtures.ts",
        "packages/platform-dokploy/live/own-image.live.ts",
        "packages/platform-dokploy/live/test-dokploy.ts",
      ].sort(),
    );
  });
});

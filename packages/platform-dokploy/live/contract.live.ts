// The contract of the platform seam (`@pitrus/core/testing`), replayed against the test Dokploy with the member's key.
import { type DatabaseRef, resourceName, serverRef } from "@pitrus/core";
import { platformContract, type PlatformContractSubject } from "@pitrus/core/testing";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { postgresRef, PANEL_SERVER } from "../src/names.js";
import { DokployPlatform } from "../src/platform.js";
import { CONTRACT_FILE, CONTRACT_SETTINGS, fillTask, verifyTask } from "../test/postgres-tasks.js";
import {
  createFixtures,
  deleteFixtures,
  type Fixtures,
  OTHER_SHELL_IMAGE,
  recordingFetch,
  SHELL_IMAGE,
  uniqueWord,
} from "./fixtures.js";
import { liveLockFolder, readTestAccess, STEP_WORD } from "./test-dokploy.js";

const access = readTestAccess();
const routes = new Set<string>();

/**
 * The routes of Dokploy the gestures call (architecture, section 4.3), with those of the jobs ("travaux ponctuels"):
 * the contract must call each with the member's key.
 */
const SECTION_4_3_ROUTES = [
  "compose.create",
  "compose.update",
  "compose.deploy",
  "postgres.one",
  "mounts.create",
  "postgres.update",
  "postgres.deploy",
  "postgres.create",
  "postgres.readLogs",
  "mounts.remove",
  "postgres.stop",
  "postgres.remove",
  // The jobs: follow, read the logs of, and delete.
  "deployment.allByCompose",
  "docker.getContainersByAppNameMatch",
  "compose.readLogs",
  "compose.delete",
];
let fixtures: Fixtures | undefined;

describe("the platform contract, on the test Dokploy with the member's key", () => {
  const platform = new DokployPlatform({
    url: access.url,
    agentEnvironment: inject("testEnvironment"),
    fetch: recordingFetch(routes),
    // Its creations with the member's key go one at a time with those of apps/live, which change the member's list.
    creationLock: liveLockFolder(),
  });
  const session = platform.open(access.member);

  beforeAll(async () => {
    fixtures = await createFixtures(access, inject("testEnvironment"));
  });

  afterAll(async () => {
    if (fixtures !== undefined) await deleteFixtures(access, fixtures);
    console.log(`\nRoutes the adapter called with the member's key: ${[...routes].sort().join(", ")}`);
  });

  async function subject(): Promise<PlatformContractSubject> {
    if (fixtures === undefined) throw new Error("The fixtures are not ready.");
    const existing: DatabaseRef = postgresRef(fixtures.existingId);
    const details = await session.readDatabase({ ref: existing });
    if (details === undefined) throw new Error("The member does not see the running fixture.");
    const unique = uniqueWord();
    const mark = `mark${unique}`;
    return {
      platform,
      session,
      existing,
      foreignNamed: resourceName({ purpose: "contract", owner: STEP_WORD, detail: "foreign" }),
      // The fixtures' server: the panel's own, or the remote one `PITRUS_LIVE_SERVER` names.
      server: fixtures.serverId === undefined ? PANEL_SERVER : serverRef(fixtures.serverId),
      serverName: fixtures.serverId === undefined ? undefined : process.env.PITRUS_LIVE_SERVER?.trim(),
      // The running fixture's settings openapi.json does not describe (EXISTING_UNDESCRIBED_SETTINGS) are copied too.
      notCopied: [],
      agentImage: SHELL_IMAGE,
      otherAgentImage: OTHER_SHELL_IMAGE,
      rendered: CONTRACT_SETTINGS,
      // As a restore gives it: the image's entry point run as a command of its own, a variable left out.
      copyStartup: (original) => ({
        ...original,
        command: ["docker-entrypoint.sh", "postgres"],
        environment: (original.environment ?? []).filter((variable) => variable.name !== "TZ"),
      }),
      file: CONTRACT_FILE,
      seed: {
        fill: (dataPath) => fillTask(dataPath, details.mainUser, mark),
        verify: (copy) => verifyTask(copy, mark),
      },
      unique,
    };
  }

  for (const check of platformContract) {
    it(check.name, async () => {
      await check.run(await subject());
    });
  }

  it("called every route of the architecture's section 4.3 with the member's key", () => {
    expect(SECTION_4_3_ROUTES.filter((route) => !routes.has(route))).toEqual([]);
  });
});

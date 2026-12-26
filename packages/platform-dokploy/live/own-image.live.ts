// The change of the image Pitrus itself runs on (docs/adr/0058), on the test Dokploy with the member's key: a service
// that stands for Pitrus, created by the owner as the catalog does, is unseen until the member is given it, then runs
// another image, and keeps the one it runs when the next cannot be pulled. The process that asks is not the one
// replaced here, so it sees each end.
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { record, text } from "../src/json.js";
import { DokployPlatform } from "../src/platform.js";
import { DokployReader } from "../src/resources.js";
import {
  grantMember,
  liveLockFolder,
  liveServer,
  memberClient,
  ownerClient,
  readTestAccess,
  requireLiveServer,
  rightsLock,
  STEP_PREFIX,
} from "./test-dokploy.js";

const access = readTestAccess();
const FORMER = "busybox:1.36";
const NEWER = "busybox:1.37";
const MISSING = "busybox:0.0.0-pitrus-never-published";

const composeFile = (image: string) =>
  [
    "# A comment of the person's, which an update keeps.",
    "services:",
    "  pitrus:",
    `    image: ${image} # the image of Pitrus`,
    '    command: ["sleep", "3600"]',
    "    stop_grace_period: 1s",
    "",
  ].join("\n");

describe("the image Pitrus itself runs on, on the test Dokploy with the member's key", () => {
  const environmentId = inject("testEnvironment");
  const owner = ownerClient(access);
  const member = memberClient(access);
  const reader = new DokployReader(owner);
  const session = new DokployPlatform({
    url: access.url,
    agentEnvironment: environmentId,
    creationLock: liveLockFolder(),
  }).open(access.member);
  let composeId = "";

  async function service() {
    const read = await reader.compose(composeId);
    if (typeof read === "string") throw new Error("The service of the test is not there.");
    return read;
  }

  /** The one container of the service, once it runs. */
  async function container(): Promise<string> {
    for (let tries = 0; tries < 40; tries++) {
      const running = (await reader.containers(await service())).filter(({ state }) => state === "running");
      if (running.length === 1 && running[0] !== undefined) return running[0].containerId;
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    }
    throw new Error("The service of the test does not run one container.");
  }

  beforeAll(async () => {
    const serverId = await liveServer(owner, member);
    requireLiveServer(serverId, "The service that stands for Pitrus");
    const created = await owner.post("compose.create", {
      name: `${STEP_PREFIX}own-image`,
      environmentId,
      ...(serverId === undefined ? {} : { serverId }),
      composeType: "docker-compose",
      description: "Stands for Pitrus in its live tests, deleted by them",
    });
    composeId = text(record(created, "compose service"), "composeId");
    await owner.post("compose.update", { composeId, sourceType: "raw", composeFile: composeFile(FORMER) });
    await owner.post("compose.deploy", { composeId });
    await container();
  });

  afterAll(async () => {
    if (composeId !== "") await owner.post("compose.delete", { composeId, deleteVolumes: true }, 600_000);
  });

  it("is unseen until the member is given the service", async () => {
    expect(await session.updateOwnImage((await container()).slice(0, 12), NEWER)).toEqual({ state: "unseen" });
    expect((await service()).composeFile).toBe(composeFile(FORMER));
  });

  it("is changed alone, and the container is replaced", async () => {
    await grantMember(owner, member, { services: [composeId] }, rightsLock(access.url));
    const before = await container();
    const update = await session.updateOwnImage(before.slice(0, 12), NEWER);
    if (update.state !== "asked") throw new Error(`The update is ${update.state}.`);
    expect(await update.ended).toBe("deployed");
    expect((await service()).composeFile).toBe(composeFile(NEWER));
    expect(await container()).not.toBe(before);
  });

  it("stays as it was when the new one cannot be pulled, the container never stopped", async () => {
    const before = await container();
    const update = await session.updateOwnImage(before.slice(0, 12), MISSING);
    if (update.state !== "asked") throw new Error(`The update is ${update.state}.`);
    expect(await update.ended).toBe("failed");
    expect((await service()).composeFile).toBe(composeFile(NEWER));
    expect(await container()).toBe(before);
  });
});

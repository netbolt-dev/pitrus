// `pnpm --filter @pitrus/live image:agent`: builds the agent's image on the test Dokploy from a commit (`HEAD`, or
// the one in PITRUS_COMMIT), with the member's key, and prints the name compose services give as their `image`. A
// recent build of the same commit is reused (PITRUS_LIVE_IMAGE_REUSE_MINUTES, 120 by default; 0 builds again). With
// PITRUS_LIVE_SERVER, on that remote server, whose Docker then holds the image.
import { expect, it } from "vitest";

import { memberClient, ownerClient, readTestAccess } from "../src/access.js";
import { testEnvironment } from "../src/dokploy.js";
import { AGENT_IMAGE, buildImage, onRemoteServer } from "../src/image.js";
import { liveServer } from "../src/server.js";

it("builds the agent's image on the test Dokploy", async () => {
  const access = readTestAccess();
  const member = memberClient(access);
  const serverId = await liveServer(ownerClient(access), member);
  const recipe = serverId === undefined ? AGENT_IMAGE : onRemoteServer(AGENT_IMAGE, serverId);
  const built = await buildImage(access, member, await testEnvironment(member), recipe, process.env.PITRUS_COMMIT);
  if (built.uncommittedChanges) {
    console.warn("The working tree has changes the image does not hold: it is built from the commit alone.");
  }
  console.log(
    `\nImage: ${built.image}\nCommit: ${built.revision}\n` +
      (built.reused ? "Reused from an earlier build." : `Built in ${String(built.buildSeconds)} s.`),
  );
  expect(built.image).toMatch(
    new RegExp(`^shared-agent-image-(remote-)?${built.revision.slice(0, 12)}-[a-z0-9]+:latest$`, "u"),
  );
});

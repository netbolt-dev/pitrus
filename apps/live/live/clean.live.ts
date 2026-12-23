// `pnpm --filter @pitrus/live clean`: puts away what earlier runs of the step left, and the applications of older
// builds of the agent's image and of the interface's, on the panel's server and on a remote one: all but the current commit's (`HEAD`, or
// PITRUS_COMMIT), those built in the last two hours, and those building (src/image.ts). It prints Docker's use of the
// disk before and after, read with the owner's key, which says whether deleting an application freed its image. It
// cleans nothing else of the server. The global setup does the rest: it deletes the step's services, empties the step's
// folder of the bucket and checks that nothing of the run is left (live/global-setup.ts).
import { execFileSync } from "node:child_process";

import { it } from "vitest";

import { memberClient, ownerClient, readTestAccess } from "../src/access.js";
import { describeDiskUsage, diskUsage } from "../src/capacity.js";
import { testEnvironment } from "../src/dokploy.js";
import { AGENT_IMAGE, pruneBuilds, remoteBuilds, serverImage } from "../src/image.js";

it("deletes the applications of older builds of the agent's image", async () => {
  const access = readTestAccess();
  const owner = ownerClient(access);
  const member = memberClient(access);
  const revision = execFileSync("git", ["rev-parse", "--verify", `${process.env.PITRUS_COMMIT ?? "HEAD"}^{commit}`], {
    encoding: "utf8",
  }).trim();
  const usage = async (): Promise<string[]> =>
    describeDiskUsage(diskUsage(await owner.get("settings.getDockerDiskUsage", {}).catch(() => undefined)));
  const before = await usage();
  const environmentId = await testEnvironment(member);
  // Those of the panel's server, then those of a remote server (S13), which are applications of their own; the agent's
  // image, then the interface's (S22), whose build arguments do not count in the names of its applications.
  const server = serverImage("");
  const deleted = [
    ...(await pruneBuilds(member, environmentId, AGENT_IMAGE, revision)),
    ...(await pruneBuilds(member, environmentId, remoteBuilds(AGENT_IMAGE), revision)),
    ...(await pruneBuilds(member, environmentId, server, revision)),
  ];
  const after = await usage();
  console.log(
    `\nApplications of older builds deleted: ${deleted.length === 0 ? "none" : deleted.join(", ")}` +
      `\nDocker before:\n  ${before.join("\n  ")}\nDocker after:\n  ${after.join("\n  ")}`,
  );
});

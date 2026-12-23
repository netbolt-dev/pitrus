// `pnpm --filter @pitrus/live bench:agent`: measures the encryption of the agent on the test server, in a job on the
// agent's image built from the commit (apps/agent/bench/linux.ts), and prints the results. PITRUS_BENCH_GIB sets the
// size of each stream (2 GiB by default), PITRUS_BENCH_RUNS the number of runs (3), PITRUS_BENCH_HEAPS the limits of
// the heap to compare (`default,64,16`). With PITRUS_LIVE_SERVER, the image is built and measured on that remote server.
import { expect, it } from "vitest";

import { memberClient, ownerClient, readTestAccess } from "../src/access.js";
import { onServer, runOnce } from "../src/compose.js";
import { testEnvironment } from "../src/dokploy.js";
import { AGENT_IMAGE, buildImage, onRemoteServer } from "../src/image.js";
import { liveServer } from "../src/server.js";
import { stepPrefix, stepWord } from "../src/step.js";

it("measures the encryption on the test server", async () => {
  const access = readTestAccess();
  const member = memberClient(access);
  const environmentId = await testEnvironment(member);
  const serverId = await liveServer(ownerClient(access), member);
  const recipe = serverId === undefined ? AGENT_IMAGE : onRemoteServer(AGENT_IMAGE, serverId);
  const { image, revision } = await buildImage(access, member, environmentId, recipe, process.env.PITRUS_COMMIT);
  const size = process.env.PITRUS_BENCH_GIB ?? "2";
  const runs = process.env.PITRUS_BENCH_RUNS ?? "3";
  const heaps = process.env.PITRUS_BENCH_HEAPS ?? "default,64,16";
  if (!/^\d+(\.\d+)?$/u.test(size) || !/^\d+$/u.test(runs) || !/^(default|\d+)(,(default|\d+))*$/u.test(heaps))
    throw new Error("PITRUS_BENCH_GIB, _RUNS or _HEAPS is not valid.");
  const logs = await runOnce(member, {
    environmentId,
    ...onServer(serverId),
    name: `${stepPrefix()}bench`,
    description: `Pitrus ${stepWord(stepPrefix()).toUpperCase()}: measures the encryption of the agent, deleted after`,
    composeFile: [
      "services:",
      "  bench:",
      `    image: "${image}"`,
      '    restart: "no"',
      `    command: ["node", "bench/linux.ts", "${size}", "${runs}", "${heaps}"]`,
      "",
    ].join("\n"),
    container: "bench",
    timeoutMs: 3_600_000,
  });
  console.log(`\nImage ${image}, commit ${revision}\n${logs.join("\n")}`);
  expect(logs.some((line) => line.includes("| encrypt, 5 streams |"))).toBe(true);
});

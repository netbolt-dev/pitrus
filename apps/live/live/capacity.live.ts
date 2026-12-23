// `pnpm --filter @pitrus/live capacity`: the capacity of the test server, without SSH (S27). A
// probe job of the member's, on the official `postgres:18` image, reads the machine's processors, memory and load,
// and the file system of Docker's volumes through a volume of its own, deleted with it. The owner's key, which stands
// for the person, reads what Dokploy shows of the server: its nodes, its settings of builds and of Docker's cleanup,
// and Docker's use of the disk, the images of the builds of each commit among them. It prints how many trials the server takes at once (src/capacity.ts).
// With PITRUS_LIVE_SERVER, the probe and the nodes are those of that server; Dokploy gives the use of the disk of its
// own server only.
import { expect, it } from "vitest";

import { memberClient, ownerClient, readTestAccess } from "../src/access.js";
import { CAPACITY_SCRIPT, describeCapacity, describeDiskUsage, diskUsage, parseCapacity } from "../src/capacity.js";
import { onServer, runOnce } from "../src/compose.js";
import { isRecord, records, testEnvironment } from "../src/dokploy.js";
import { liveServer } from "../src/server.js";
import { stepPrefix, stepWord } from "../src/step.js";

/** What Dokploy says of a field, if it says it. */
const told = (value: unknown): string => (value === undefined ? "not told" : JSON.stringify(value));

it("reads the capacity of the test server", async () => {
  const access = readTestAccess();
  const owner = ownerClient(access);
  const member = memberClient(access);
  const environmentId = await testEnvironment(member);
  const prefix = stepPrefix();
  const serverId = await liveServer(owner, member);
  const lines: string[] = [
    serverId === undefined ? "Server: Dokploy's own" : "Server: the one PITRUS_LIVE_SERVER names",
  ];

  // What Dokploy shows, read only.
  const nodes = records(await owner.get("swarm.getNodes", onServer(serverId)).catch(() => []));
  for (const [index, node] of nodes.entries()) {
    const description = isRecord(node.Description) ? node.Description : {};
    const resources = isRecord(description.Resources) ? description.Resources : {};
    lines.push(
      `Dokploy node ${String(index + 1)}: NanoCPUs ${told(resources.NanoCPUs)}, ` +
        `MemoryBytes ${told(resources.MemoryBytes)}`,
    );
  }
  const settings = await owner.get("settings.getWebServerSettings", {}).catch(() => undefined);
  if (isRecord(settings)) {
    for (const [key, value] of Object.entries(settings)) {
      if (/concurrency|cleanup/iu.test(key)) lines.push(`Dokploy setting ${key}: ${told(value)}`);
    }
  }
  // The place the images take, the builds of each commit among them (src/image.ts).
  const usage = await owner.get("settings.getDockerDiskUsage", {}).catch(() => undefined);
  const rows = diskUsage(usage);
  if (serverId !== undefined) lines.push("Docker's use of the disk below: Dokploy's own server, not this one");
  lines.push(
    ...(rows.length > 0
      ? describeDiskUsage(rows)
      : [`Docker's use of the disk, as Dokploy gives it: ${JSON.stringify(usage ?? null).slice(0, 500)}`]),
  );

  // What the machine tells a job.
  const logs = await runOnce(member, {
    environmentId,
    ...onServer(serverId),
    name: `${prefix}capacity`,
    description: `Pitrus ${stepWord(prefix).toUpperCase()}: reads the capacity of the server, deleted after`,
    composeFile: [
      "services:",
      "  probe:",
      '    image: "postgres:18"',
      '    restart: "no"',
      `    entrypoint: ["sh", "-c", ${JSON.stringify(CAPACITY_SCRIPT.replaceAll("$", "$$$$"))}]`,
      '    volumes: ["probe:/pitrus-probe"]',
      "volumes:",
      "  probe: {}",
      "",
    ].join("\n"),
    container: "probe",
    timeoutMs: 600_000,
  });
  const capacity = parseCapacity(logs);
  console.log(`\n${[...lines, ...describeCapacity(capacity)].join("\n")}`);
  expect(capacity.cores).toBeGreaterThan(0);
});

// `pnpm --filter @pitrus/live receiver`: deploys the receiver of heartbeats and alerts on the test Dokploy, sends it a
// heartbeat from a job on dokploy-network, reads it back through Dokploy's API, and deletes both. With
// PITRUS_LIVE_SERVER, all of it on that remote server, whose own dokploy-network the job reaches the receiver by.
import { randomBytes } from "node:crypto";

import { expect, it } from "vitest";

import { memberClient, ownerClient, readTestAccess } from "../src/access.js";
import { onServer, runOnce } from "../src/compose.js";
import { testEnvironment } from "../src/dokploy.js";
import { AGENT_IMAGE, buildImage, onRemoteServer } from "../src/image.js";
import { Receiver, tokenDigest } from "../src/receiver.js";
import { liveServer } from "../src/server.js";
import { stepPrefix, stepWord } from "../src/step.js";

it("receives a heartbeat sent on dokploy-network", async () => {
  const access = readTestAccess();
  const member = memberClient(access);
  const environmentId = await testEnvironment(member);
  const serverId = await liveServer(ownerClient(access), member);
  const recipe = serverId === undefined ? AGENT_IMAGE : onRemoteServer(AGENT_IMAGE, serverId);
  const { image } = await buildImage(access, member, environmentId, recipe, process.env.PITRUS_COMMIT);
  const receiver = await Receiver.deploy(member, environmentId, image, `${stepPrefix()}receiver`, serverId);
  try {
    const token = randomBytes(12).toString("hex");
    const logs = await runOnce(member, {
      environmentId,
      ...onServer(serverId),
      name: `${stepPrefix()}probe`,
      description: `Pitrus ${stepWord(stepPrefix()).toUpperCase()}: sends one heartbeat to the receiver, deleted after`,
      composeFile: [
        "services:",
        "  probe:",
        `    image: "${image}"`,
        '    restart: "no"',
        "    environment:",
        "      HEARTBEAT_URL: ${HEARTBEAT_URL}",
        `    command: ["node", "-e", "const r = await fetch(process.env.HEARTBEAT_URL); console.log('status', r.status)"]`,
        "    networks: [dokploy-network]",
        "networks:",
        "  dokploy-network:",
        "    external: true",
        "",
      ].join("\n"),
      env: `HEARTBEAT_URL='${receiver.url("heartbeat", token)}'`,
      container: "probe",
      timeoutMs: 600_000,
    });
    expect(logs).toContain("status 200");
    const received = await receiver.received();
    expect(received.filter((item) => item.channel === "heartbeat" && item.token === tokenDigest(token))).toHaveLength(
      1,
    );
    expect((await receiver.logs()).join("\n")).not.toContain(token);
  } finally {
    await receiver.delete();
  }
});

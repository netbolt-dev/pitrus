// Compose services of the tools on the test Dokploy: created, deployed, followed and deleted with the member's key,
// as the product does. A service run once (a measure, a check) is deleted with its volumes even after a failure.

import type { LiveClient } from "./access.js";
import { type Json, record, records, text, waitFor } from "./dokploy.js";
import { oneAtATime } from "./run-lock.js";
import { requireLiveServer } from "./server.js";

/** A compose service the tools created. */
export interface ComposeService {
  readonly composeId: string;
  readonly appName: string;
  /** Its remote server, whose Docker holds its containers; the panel's own without one. */
  readonly serverId?: string;
}

/** The `serverId` to give a route for a service's server, nothing for the panel's own. */
export const onServer = (serverId: string | undefined): { serverId?: string } =>
  serverId === undefined ? {} : { serverId };

/** Creates a compose service, writes its file and environment, and deploys it; waits for the deployment to end. */
export async function deployCompose(
  client: LiveClient,
  service: {
    readonly environmentId: string;
    /** The remote server it runs on, the panel's own without one. */
    readonly serverId?: string;
    readonly name: string;
    readonly description: string;
    readonly composeFile: string;
    readonly env?: string;
  },
): Promise<ComposeService> {
  requireLiveServer(service.serverId, `The service ${service.name}`);
  // One creation at a time across the trials, read back before the next (src/run-lock.ts).
  const deployed = await oneAtATime(async () => {
    const created = record(
      await client.post("compose.create", {
        name: service.name,
        appName: service.name,
        environmentId: service.environmentId,
        ...onServer(service.serverId),
        composeType: "docker-compose",
        description: service.description,
      }),
      "compose service",
    );
    const made: ComposeService = {
      composeId: text(created, "composeId"),
      appName: text(created, "appName"),
      ...onServer(service.serverId),
    };
    await client.get("compose.one", { composeId: made.composeId });
    return made;
  });
  try {
    await redeployCompose(client, deployed, service.composeFile, service.env ?? "");
  } catch (error) {
    await oneAtATime(() =>
      client.post("compose.delete", { composeId: deployed.composeId, deleteVolumes: true }, 600_000),
    );
    throw error;
  }
  return deployed;
}

/** Writes a compose service's file and environment, then deploys it and waits for that deployment to end. */
export async function redeployCompose(
  client: LiveClient,
  service: ComposeService,
  composeFile: string,
  env: string,
): Promise<void> {
  await client.post("compose.update", {
    composeId: service.composeId,
    sourceType: "raw",
    composeType: "docker-compose",
    composeFile,
    env,
  });
  await deployAsItIs(client, service, env);
}

/**
 * Deploys a compose service as it is set, and waits for that deployment to end; a failure shows the end of its log,
 * without the values of `env`.
 */
export async function deployAsItIs(client: LiveClient, service: ComposeService, env = ""): Promise<void> {
  const before = new Set(
    records(await client.get("deployment.allByCompose", { composeId: service.composeId })).map((item) =>
      text(item, "deploymentId"),
    ),
  );
  await client.post("compose.deploy", { composeId: service.composeId });
  const deployment = await waitFor(
    "the deployment of a compose service",
    async () => {
      const latest = records(await client.get("deployment.allByCompose", { composeId: service.composeId })).find(
        (item) => !before.has(text(item, "deploymentId")),
      );
      return latest !== undefined && latest.status !== "running" ? latest : undefined;
    },
    { timeoutMs: 1_200_000 },
  );
  if (deployment.status !== "done") {
    const logs = await client.get("deployment.readLogs", { deploymentId: text(deployment, "deploymentId"), tail: 40 });
    throw new Error(
      `The deployment of ${service.appName} ended ${String(deployment.status)}:\n` +
        redactEnvironment(typeof logs === "string" ? logs : "", env),
    );
  }
}

/** Hides from a text every value of an environment, written as `NAME=value` lines, before it reaches an error. */
export function redactEnvironment(output: string, env: string): string {
  const values = env
    .split("\n")
    .filter((line) => line.includes("="))
    .map((line) => line.slice(line.indexOf("=") + 1).trim())
    .filter((value) => value.length >= 4)
    .sort((a, b) => b.length - a.length);
  return values.reduce((redacted, value) => redacted.split(value).join("[redacted]"), output);
}

/** The containers of a compose service, by their service name in the file. */
export async function containers(client: LiveClient, service: ComposeService): Promise<Map<string, Json>> {
  const found = records(
    // The Docker of its server: without a `serverId`, Dokploy reads the panel's.
    await client.get("docker.getContainersByAppNameMatch", {
      appName: service.appName,
      appType: "docker-compose",
      ...onServer(service.serverId),
    }),
  );
  const byService = new Map<string, Json>();
  for (const container of found) {
    const match = new RegExp(`^${service.appName}-(.+)-\\d+$`, "u").exec(text(container, "name"));
    if (match?.[1] !== undefined) byService.set(match[1], container);
  }
  return byService;
}

/**
 * The most lines Dokploy gives of a container's logs, in `compose.readLogs` (and `deployment.readLogs`): it refuses a
 * larger `tail` outright. The global setup checks it before a run deploys anything (src/preflight.ts).
 */
export const MAX_LOG_LINES = 10_000;

/** The logs of one container of a compose service, Docker's timestamps removed. */
export async function containerLogs(
  client: LiveClient,
  service: ComposeService,
  container: Json,
  tail = 2000,
): Promise<string[]> {
  if (tail > MAX_LOG_LINES) {
    throw new Error(
      `Dokploy gives at most ${String(MAX_LOG_LINES)} lines of a container's logs; ${String(tail)} asked.`,
    );
  }
  const logs = await client.get("compose.readLogs", {
    composeId: service.composeId,
    containerId: text(container, "containerId"),
    tail,
  });
  return (typeof logs === "string" ? logs : "")
    .split("\n")
    .map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T\S+Z /u, "").replace(/\r$/u, ""))
    .filter((line) => line.length > 0);
}

/** Deletes a compose service with its volumes, one deletion or creation at a time across the trials. */
export async function deleteCompose(client: LiveClient, service: ComposeService): Promise<void> {
  await oneAtATime(() => client.post("compose.delete", { composeId: service.composeId, deleteVolumes: true }, 600_000));
  // Gone only once its containers are: a stopping agent still writes its last state.
  await waitFor(
    `the containers of ${service.appName} to be gone`,
    async () => ((await containers(client, service)).size === 0 ? true : undefined),
    { timeoutMs: 300_000, everyMs: 5_000 },
  );
}

/** A compose service by its identifier, with its `appName`. */
export async function composeService(client: LiveClient, composeId: string): Promise<ComposeService> {
  const compose = record(await client.get("compose.one", { composeId }), "compose service");
  const serverId = typeof compose.serverId === "string" ? compose.serverId : undefined;
  return { composeId, appName: text(compose, "appName"), ...onServer(serverId) };
}

/**
 * Runs a compose service once: deploys it, waits until the container of `container` has exited, reads its logs, and
 * deletes the service with its volumes, even after a failure. Fails if the container exits with another code than 0.
 */
export async function runOnce(
  client: LiveClient,
  service: {
    readonly environmentId: string;
    /** The remote server it runs on, the panel's own without one. */
    readonly serverId?: string;
    readonly name: string;
    readonly description: string;
    readonly composeFile: string;
    readonly env?: string;
    readonly container: string;
    readonly timeoutMs: number;
  },
): Promise<string[]> {
  const deployed = await deployCompose(client, service);
  try {
    const container = await waitFor(
      `the end of ${service.container}`,
      async () => {
        const found = (await containers(client, deployed)).get(service.container);
        return found?.state === "exited" ? found : undefined;
      },
      { timeoutMs: service.timeoutMs, everyMs: 5_000 },
    );
    const logs = await containerLogs(client, deployed, container);
    const status = typeof container.status === "string" ? container.status : "";
    if (!status.includes("Exited (0)")) {
      const tail = redactEnvironment(logs.slice(-40).join("\n"), service.env ?? "");
      throw new Error(`${service.container} ended "${status}":\n${tail}`);
    }
    return logs;
  } finally {
    await deleteCompose(client, deployed);
  }
}

// The tunnel between the agent and the storage of the trial of S20 (receiver/proxy.mjs): a compose service of the test
// project on dokploy-network, on the agent's image, never exposed. Stopped through Dokploy, it cuts the storage off a
// running agent; started again, it gives it back.
import { readFileSync } from "node:fs";

import type { LiveClient } from "./access.js";
import { type ComposeService, containerLogs, containers, deleteCompose, deployCompose, onServer } from "./compose.js";
import { waitFor } from "./dokploy.js";

/** The script the tunnel runs. */
export const PROXY_SCRIPT = readFileSync(new URL("../receiver/proxy.mjs", import.meta.url), "utf8");

/** The port the tunnel listens on, on dokploy-network only. */
export const PROXY_PORT = 3128;

/** The compose file of a tunnel. Its host name on dokploy-network is its container's name. */
export function proxyComposeFile(image: string): string {
  return [
    "services:",
    "  proxy:",
    `    image: ${JSON.stringify(image)}`,
    "    restart: unless-stopped",
    `    command: ["node", "/pitrus/proxy.mjs", "${String(PROXY_PORT)}"]`,
    "    configs:",
    "      - source: proxy",
    "        target: /pitrus/proxy.mjs",
    "    networks: [dokploy-network]",
    "configs:",
    "  proxy:",
    // Compose interpolates `${...}` in the whole file: `$$` keeps the script's own dollars.
    `    content: ${JSON.stringify(PROXY_SCRIPT.replaceAll("$", "$$$$"))}`,
    "networks:",
    "  dokploy-network:",
    "    external: true",
    "",
  ].join("\n");
}

/** How many times the tunnel started listening, from its log lines. */
export function proxyStarts(lines: readonly string[]): number {
  return lines.filter((line) => line.startsWith("pitrus-proxy listening")).length;
}

/** A tunnel deployed on the test Dokploy. */
export class StorageProxy {
  private constructor(
    private readonly client: LiveClient,
    readonly service: ComposeService,
  ) {}

  /** Deploys the tunnel on the server of the agent it serves (`serverId`), the panel's own without one. */
  static async deploy(
    client: LiveClient,
    environmentId: string,
    image: string,
    name: string,
    serverId?: string,
  ): Promise<StorageProxy> {
    const service = await deployCompose(client, {
      environmentId,
      ...onServer(serverId),
      name,
      description: "Pitrus S20: the tunnel between the agent and the test bucket, deleted after",
      composeFile: proxyComposeFile(image),
    });
    const proxy = new StorageProxy(client, service);
    await proxy.#listening(1);
    return proxy;
  }

  /** The tunnel's host name on dokploy-network: the name compose gives its container. */
  get host(): string {
    return `${this.service.appName}-proxy-1`;
  }

  /** The address the agent's `HTTPS_PROXY` takes. */
  get url(): string {
    return `http://${this.host}:${String(PROXY_PORT)}`;
  }

  async logs(): Promise<string[]> {
    const container = (await containers(this.client, this.service)).get("proxy");
    return container === undefined ? [] : containerLogs(this.client, this.service, container, 10_000);
  }

  /** Stops the tunnel: the agent's requests to the storage fail. */
  async stop(): Promise<void> {
    await this.client.post("compose.stop", { composeId: this.service.composeId }, 600_000);
    // Dokploy may answer before Docker stopped the container on a remote server: the cut starts when it has.
    await waitFor(
      "the tunnel to stop",
      async () => {
        const state = (await containers(this.client, this.service)).get("proxy")?.state;
        return state === undefined || state === "running" ? undefined : true;
      },
      { timeoutMs: 180_000, everyMs: 2_000 },
    );
  }

  /** Starts the tunnel again, and waits until it listens. */
  async start(): Promise<void> {
    const before = proxyStarts(await this.logs());
    await this.client.post("compose.start", { composeId: this.service.composeId }, 600_000);
    await this.#listening(before + 1);
  }

  async delete(): Promise<void> {
    await deleteCompose(this.client, this.service);
  }

  async #listening(starts: number): Promise<void> {
    await waitFor("the tunnel to listen", async () => (proxyStarts(await this.logs()) >= starts ? true : undefined), {
      timeoutMs: 180_000,
      everyMs: 5_000,
    });
  }
}

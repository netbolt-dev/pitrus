// The receiver of heartbeats and alerts of the tests (receiver/receiver.mjs): a compose
// service of the test project on dokploy-network, on the agent's image, reached by its name and never exposed. What
// it received is read in its container's logs through Dokploy's API.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import type { LiveClient } from "./access.js";
import { type ComposeService, containerLogs, containers, deleteCompose, deployCompose, onServer } from "./compose.js";
import { isRecord, waitFor } from "./dokploy.js";
import { receiverStarts } from "./restart.js";

/** The script the receiver runs. */
export const RECEIVER_SCRIPT = readFileSync(new URL("../receiver/receiver.mjs", import.meta.url), "utf8");

/** The port the receiver listens on, on dokploy-network only. */
export const RECEIVER_PORT = 8080;

/** What the receiver writes of a token: the first 12 hexadecimal characters of its SHA-256. */
export function tokenDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 12);
}

/** One request the receiver got. */
export interface Received {
  readonly time: string;
  readonly method: string;
  readonly channel: string;
  /** The digest of the token of the address (`tokenDigest`). */
  readonly token: string;
  readonly bytes: number;
  /** The JSON body, when there was one. */
  readonly body?: unknown;
}

/** Reads the requests from the receiver's log lines. */
export function parseReceived(lines: readonly string[]): Received[] {
  const received: Received[] = [];
  for (const line of lines) {
    const match = /^pitrus-receiver (\{.*\})$/u.exec(line);
    if (match?.[1] === undefined) continue;
    const parsed: unknown = JSON.parse(match[1]);
    if (isRecord(parsed)) received.push(parsed as unknown as Received);
  }
  return received;
}

/** The compose file of a receiver. Its host name on dokploy-network is its container's name. */
export function receiverComposeFile(image: string): string {
  return [
    "services:",
    "  receiver:",
    `    image: ${JSON.stringify(image)}`,
    "    restart: unless-stopped",
    `    command: ["node", "/pitrus/receiver.mjs", "${String(RECEIVER_PORT)}"]`,
    "    configs:",
    "      - source: receiver",
    "        target: /pitrus/receiver.mjs",
    "    networks: [dokploy-network]",
    "configs:",
    "  receiver:",
    // Compose interpolates `${...}` in the whole file: `$$` keeps the script's own dollars.
    `    content: ${JSON.stringify(RECEIVER_SCRIPT.replaceAll("$", "$$$$"))}`,
    "networks:",
    "  dokploy-network:",
    "    external: true",
    "",
  ].join("\n");
}

/** A receiver deployed on the test Dokploy. */
export class Receiver {
  private constructor(
    private readonly client: LiveClient,
    readonly service: ComposeService,
  ) {}

  /** Deploys a receiver, on the agent's server: the agent reaches it by the `dokploy-network` of that server only. */
  static async deploy(
    client: LiveClient,
    environmentId: string,
    image: string,
    name: string,
    serverId?: string,
  ): Promise<Receiver> {
    const service = await deployCompose(client, {
      environmentId,
      ...onServer(serverId),
      name,
      description: "Pitrus tests: receives heartbeats and alerts, deleted after",
      composeFile: receiverComposeFile(image),
    });
    const receiver = new Receiver(client, service);
    try {
      await waitFor(
        "the receiver to listen",
        async () => (receiverStarts(await receiver.logs()) > 0 ? true : undefined),
        { timeoutMs: 180_000, everyMs: 5_000 },
      );
    } catch (error) {
      const container = (await containers(client, service)).get("receiver");
      const state = container === undefined ? "no container" : String(container.status);
      const tail = (await receiver.logs()).slice(-20).join("\n");
      await deleteCompose(client, service);
      throw new Error(`The receiver did not listen (${state}):\n${tail}`, { cause: error });
    }
    return receiver;
  }

  /** The receiver's host name on dokploy-network: the name compose gives its container. */
  get host(): string {
    return `${this.service.appName}-receiver-1`;
  }

  /** The address of a channel, with a token, as the agent's settings take it. */
  url(channel: string, token: string): string {
    return `http://${this.host}:${String(RECEIVER_PORT)}/${channel}/${token}`;
  }

  /** The receiver's log lines, as Dokploy gives them. */
  async logs(): Promise<string[]> {
    const container = (await containers(this.client, this.service)).get("receiver");
    return container === undefined ? [] : containerLogs(this.client, this.service, container, 10_000);
  }

  /** What the receiver got, oldest first. */
  async received(): Promise<Received[]> {
    return parseReceived(await this.logs());
  }

  async delete(): Promise<void> {
    await deleteCompose(this.client, this.service);
  }
}

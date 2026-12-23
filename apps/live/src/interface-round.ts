// The rounds of the interface's monitoring, for the trial of S20 on the test Dokploy (docs/adr/0023): what
// `MonitoringService` of the server does every minute, made of the same functions of the core, with the trial's
// storage and the member's platform session. The interface runs on the person's machine during the trial, which
// cannot reach the receiver on dokploy-network: each alert it sends goes there through a job on the agent's image,
// whose address travels in the job's environment in Dokploy, never in its file.
import {
  type AgentId,
  type Alert,
  alertRequest,
  type ChainIndex,
  checkReadiness,
  type DatabaseId,
  type DatabaseRef,
  type Engine,
  monitoringRound,
  type ObjectStorage,
  type PlatformSession,
  type Readiness,
  type RepositoryProgress,
  type RepositoryWatch,
  type StateSightings,
  type VerifyingKey,
  verifyRepository,
} from "@pitrus/core";

import type { LiveClient } from "./access.js";
import { onServer, runOnce } from "./compose.js";

/** A protected database the round checks on the platform. */
export interface WatchedDatabase {
  readonly agent: AgentId;
  readonly database: DatabaseId;
  readonly ref: DatabaseRef;
}

/** What one round found. */
export interface RoundResult {
  readonly watch: RepositoryWatch;
  /** Every failure the round found. */
  readonly failing: readonly Alert[];
  /** The alerts due: each failure once, then again after six hours. */
  readonly due: readonly Alert[];
  /** When the round saw each agent's state change, by its own clock. */
  readonly sightings: StateSightings;
}

/**
 * The rounds of the interface, with what they keep from one to the next: the shell of `monitoringRound`, as the
 * server's `MonitoringService` is, the storage and the platform session being its ports.
 */
export class InterfaceRound {
  #known: RepositoryProgress | undefined;
  #indexes: readonly ChainIndex[] = [];
  #sent: Readonly<Record<string, string>> = {};
  /** When this shell saw each agent's state change: without them, no agent is ever silent. */
  #sightings: StateSightings = {};

  constructor(
    private readonly storage: ObjectStorage,
    private readonly certificationKey: VerifyingKey,
    private readonly engine: Engine,
    /**
     * The server's delays (docs/adr/0031): how long an agent's state may stay unchanged before it is silent, and past
     * which lag of its uploads a database is late. Production's when absent.
     */
    private readonly delays: { readonly silentAfter?: number; readonly uploadLagWarning?: number } = {},
  ) {}

  /**
   * Verifies what changed in the repository, and reads each database given on the platform, when a session is given,
   * as the interface does while it holds a platform key; then runs the core's round, and gives the alerts due to
   * `deliver`. They count as sent only once it returns: a failed delivery is tried again at the next round.
   */
  async round(
    now: Date,
    platform?: { readonly session: PlatformSession; readonly databases: readonly WatchedDatabase[] },
    deliver?: (due: readonly Alert[]) => Promise<void>,
  ): Promise<RoundResult> {
    const report = await verifyRepository(this.storage, {
      certificationKey: this.certificationKey,
      objects: "listed",
      ...(this.#known === undefined ? {} : { known: this.#known }),
      indexes: this.#indexes,
    });
    const readiness: Readiness[] = [];
    for (const database of platform?.databases ?? []) {
      const details = await platform?.session.readDatabase({ ref: database.ref });
      if (details !== undefined) readiness.push(checkReadiness(this.engine, database, details, now));
    }
    const round = monitoringRound({
      report,
      now,
      engine: (name) => (name === this.engine.name ? this.engine : undefined),
      readiness,
      sent: this.#sent,
      ...(this.delays.silentAfter === undefined ? {} : { silentAfter: this.delays.silentAfter }),
      ...(this.delays.uploadLagWarning === undefined ? {} : { uploadLagWarning: this.delays.uploadLagWarning }),
      sightings: this.#sightings,
    });
    this.#known = round.progress;
    this.#sightings = round.sightings;
    this.#indexes = report.agents.flatMap((agent) => agent.chains);
    if (round.due.length > 0) await deliver?.(round.due);
    this.#sent = round.sent;
    return { watch: round.watch, failing: round.failing, due: round.due, sightings: round.sightings };
  }
}

// It prints a status or an error's name and code for each body, never the address nor an error's message, which
// could quote it.
/** The relay's script, run by Node.js on the agent's image. */
export const RELAY_SCRIPT = [
  'const bodies = JSON.parse(Buffer.from(process.env.BODIES, "base64").toString());',
  "for (const body of bodies) {",
  "  try {",
  "    const response = await fetch(process.env.ADDRESS, {",
  '      method: "POST", headers: { "content-type": "application/json" }, body, redirect: "error",',
  "    });",
  '    console.log("relayed " + String(response.status));',
  "    if (!response.ok) process.exitCode = 1;",
  "  } catch (error) {",
  '    console.log("not relayed: " + String(error?.name) + " " + String(error?.cause?.code ?? ""));',
  "    process.exitCode = 1;",
  "  }",
  "}",
].join("\n");

/**
 * The compose file of a job that posts alert bodies to an address: the address in `ADDRESS` and the bodies, a JSON
 * array of strings in base64, in `BODIES`, both from the job's environment. Base64, since Dokploy's environment file
 * keeps the backslashes of a quoted value, which broke the JSON of the first trial.
 */
export function relayComposeFile(image: string): string {
  return [
    "services:",
    "  relay:",
    `    image: ${JSON.stringify(image)}`,
    '    restart: "no"',
    "    environment:",
    '      ADDRESS: "${ADDRESS}"',
    '      BODIES: "${BODIES}"',
    // Compose interpolates `${...}` in the whole file: `$$` keeps the script's own dollars, of which it has none.
    `    command: ["node", "--input-type=module", "-e", ${JSON.stringify(RELAY_SCRIPT.replaceAll("$", "$$$$"))}]`,
    "    networks: [dokploy-network]",
    "networks:",
    "  dokploy-network:",
    "    external: true",
    "",
  ].join("\n");
}

/**
 * Sends alerts to an address of dokploy-network, as JSON documents, through a job on the agent's image, on the agent's
 * server (`serverId`), where that image is: the panel's own without one.
 */
export async function relayAlerts(
  member: LiveClient,
  options: {
    readonly environmentId: string;
    readonly serverId?: string;
    readonly image: string;
    readonly name: string;
    readonly address: string;
    readonly alerts: readonly Alert[];
  },
): Promise<void> {
  if (options.alerts.length === 0) return;
  const bodies = options.alerts.map((alert) => alertRequest(alert, "json").body);
  const lines = await runOnce(member, {
    environmentId: options.environmentId,
    ...onServer(options.serverId),
    name: options.name,
    description: "Pitrus S20: sends the interface's alerts to the receiver, deleted after",
    composeFile: relayComposeFile(options.image),
    env: [
      `ADDRESS=${JSON.stringify(options.address)}`,
      `BODIES=${Buffer.from(JSON.stringify(bodies)).toString("base64")}`,
    ].join("\n"),
    container: "relay",
    timeoutMs: 300_000,
  });
  const relayed = lines.filter((line) => line.startsWith("relayed 2")).length;
  if (relayed !== bodies.length) {
    throw new Error(`The relay sent ${String(relayed)} of ${String(bodies.length)} alerts.`);
  }
}

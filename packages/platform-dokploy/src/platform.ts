// The platform port for Dokploy (docs/adr/0005-platform-seam.md, docs/adr/0014-dokploy-adapter.md): without a key it
// describes each step to a person (manual mode); with one it opens a session that drives Dokploy's API.

import {
  type DatabaseRef,
  handleKey,
  type InstructionFile,
  Secret,
  type KnownDatabase,
  type KnownDatabases,
  type ManualInstruction,
  type Platform,
  type PlatformCapabilities,
  type PlatformStep,
  type OutboundRule,
  type ServerRef,
} from "@pitrus/core";

import { DokployClient, type DokployRetries, type Fetch } from "./client.js";
import {
  type EnvironmentEntry,
  environmentText,
  renderAgent,
  renderJob,
  renderVolumeHelper,
  volumeHelperName,
  wipeDatabase,
  wipeJob,
} from "./compose-file.js";
import {
  appNameFor,
  CREATED_MARK,
  databaseRefShown,
  PANEL_SERVER,
  postgresRef,
  serverNameIn,
  serverRefShown,
  STARTED_MARK,
} from "./names.js";
import { DEFAULT_TIMINGS, type DokployTimings, DokploySession } from "./session.js";

/** What the Dokploy adapter is made with. */
export interface DokployPlatformOptions {
  /** The address of the Dokploy panel. */
  readonly url: string;
  /**
   * The Dokploy environment (`environmentId`) where the agent's service is created when its definition gives no
   * place (`AgentDefinition.placeRef`, which is an `environmentId`).
   */
  readonly agentEnvironment?: string;
  readonly timings?: Partial<DokployTimings>;
  /** How long one call to the API may take. 30 seconds by default. */
  readonly callTimeoutMs?: number;
  /** How a call that fails for a while is tried again (client.ts). `DEFAULT_RETRIES` by default. */
  readonly retries?: DokployRetries;
  /** Writes a line for each call tried again, and each creation looked for, without a secret. `console.warn` by default. */
  readonly log?: (line: string) => void;
  /**
   * A folder that the processes of this machine which create services on the same Dokploy with the same key at once
   * share, such as the development tools running several trials: their creations then go one at a time across those
   * processes too (`withFolderLock`). Absent, they go one at a time within the process only.
   */
  readonly creationLock?: string;
  /** The rule of the outbound addresses the calls to the panel connect by (docs/adr/0028). */
  readonly outboundRule?: OutboundRule;
  /** For tests. */
  readonly fetch?: Fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

/** Shown where a manual instruction lacks a value the person must first give. */
const MISSING = "<missing>";

/** The keys of the messages of the manual instructions, which the interface translates. */
export const MESSAGES = {
  "configure-database": "dokploy.configure-database",
  "restart-database": "dokploy.restart-database",
  "create-database": "dokploy.create-database",
  "start-database": "dokploy.start-database",
  "stop-database": "dokploy.stop-database",
  "run-job": "dokploy.run-job",
  "run-job-with-data-volume": "dokploy.run-job-with-data-volume",
  "delete-job": "dokploy.delete-job",
  "deploy-agent": "dokploy.deploy-agent",
  "replace-agent": "dokploy.replace-agent",
  "delete-agent": "dokploy.delete-agent",
  "delete-database": "dokploy.delete-database",
} as const;

/**
 * The environment of a compose service, as the text to paste in its Environment tab: the very text `apply` writes,
 * whose quotes keep each value whole (dotenv cuts an unquoted value at `#`), and with the same refusals.
 */
function environmentFile(entries: readonly EnvironmentEntry[]): InstructionFile[] {
  return entries.length === 0 ? [] : [{ name: "environment", content: Secret.of(environmentText(entries)) }];
}

/**
 * The server a service goes on, as the person picks it in Dokploy's dialog: by its name, or none for the panel's own
 * server, which the dialog offers first. A server the core knows by Dokploy's identifier only (a procedure planned with
 * a key) is shown by that identifier.
 */
function serverShown(server: ServerRef): string | undefined {
  return server === PANEL_SERVER ? undefined : (serverNameIn(server) ?? server);
}

/** The server where a service goes next to a database, as {@link serverShown} shows it. */
function serverValue(database: KnownDatabase, missing: Set<keyof KnownDatabase>): string | undefined {
  if (database.server === undefined) {
    missing.add("server");
    return MISSING;
  }
  return serverShown(database.server);
}

/** Shows the server a service goes on; none for the panel's own server. */
function setServer(values: Record<string, string | Secret>, server: string | undefined): void {
  if (server !== undefined) values.server = server;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Dokploy, as the platform of the databases. */
export class DokployPlatform implements Platform {
  readonly name = "dokploy";
  readonly capabilities: PlatformCapabilities = Object.freeze({ settingsChannel: "arguments" });
  readonly #options: DokployPlatformOptions;

  constructor(options: DokployPlatformOptions) {
    this.#options = options;
  }

  databaseRefShown(identifier: string): DatabaseRef | undefined {
    return databaseRefShown(identifier);
  }

  serverRefShown(name: string): ServerRef {
    return serverRefShown(name);
  }

  serverNameIn(server: ServerRef): string | undefined {
    return serverNameIn(server);
  }

  open(apiKey: Secret): DokploySession {
    const log =
      this.#options.log ??
      ((line: string) => {
        console.warn(line);
      });
    const client = new DokployClient({
      url: this.#options.url,
      apiKey,
      ...(this.#options.callTimeoutMs === undefined ? {} : { timeoutMs: this.#options.callTimeoutMs }),
      ...(this.#options.fetch === undefined ? {} : { fetch: this.#options.fetch }),
      ...(this.#options.outboundRule === undefined ? {} : { outboundRule: this.#options.outboundRule }),
      ...(this.#options.retries === undefined ? {} : { retries: this.#options.retries }),
      ...(this.#options.sleep === undefined ? {} : { sleep: this.#options.sleep }),
      log,
    });
    return new DokploySession(client, {
      dokploy: this.#options.url,
      ...(this.#options.creationLock === undefined ? {} : { creationLock: this.#options.creationLock }),
      ...(this.#options.agentEnvironment === undefined ? {} : { agentEnvironment: this.#options.agentEnvironment }),
      timings: { ...DEFAULT_TIMINGS, ...this.#options.timings },
      sleep: this.#options.sleep ?? sleep,
      now: this.#options.now ?? Date.now,
      log,
    });
  }

  describe(step: PlatformStep, known: KnownDatabases): ManualInstruction {
    const values: Record<string, string | Secret> = {};
    const files: InstructionFile[] = [];
    const missing = new Set<keyof KnownDatabase>();
    let asks: ManualInstruction["asks"] = [];
    let message: string = MESSAGES[step.kind];
    switch (step.kind) {
      case "configure-database":
        values.database = handleKey(step.database);
        values.presence = step.presence;
        values.arguments = step.rendered.channel === "arguments" ? step.rendered.arguments.join(" ") : "";
        files.push(...step.files.map((file) => ({ name: file.path, content: file.content })));
        break;
      case "restart-database":
      case "stop-database":
        values.database = handleKey(step.database);
        break;
      case "start-database":
        // The description first, as `apply` sets it: a database Pitrus started and that is stopped is never taken
        // for one that never started, whose data volume a job may fill.
        values.database = handleKey(step.database);
        values.description = `${CREATED_MARK} ${STARTED_MARK}`;
        break;
      case "delete-database": {
        // Stop the database, empty its data volume by the wipe job, delete the job with its volumes, then the
        // database: Dokploy keeps a database's volume when it deletes it.
        // The wipe job is named after the database: a database named by its reference only cannot be described.
        if (!("name" in step.database)) {
          throw new Error("Manual mode deletes a database named by its name: its wipe job is named after it.");
        }
        const database = known[handleKey(step.database)] ?? {};
        if (database.image === undefined) missing.add("image");
        if (database.dataVolumes?.[0] === undefined) missing.add("dataVolumes");
        const image = database.image ?? MISSING;
        const job = wipeJob(step.database.name, database.ref ?? postgresRef(MISSING), image);
        const rendered = renderJob(job, wipeDatabase(image, database.dataVolumes?.[0] ?? MISSING));
        values.database = handleKey(step.database);
        // On the database's server, in its environment: elsewhere, the job would empty a new volume of the same name.
        setServer(values, serverValue(database, missing));
        values.nextTo = handleKey(step.database);
        values.name = job.name;
        values.appName = appNameFor(job.name);
        values.description = CREATED_MARK;
        values.deleteVolumes = "true";
        files.push({ name: "compose.yml", content: rendered.composeFile });
        break;
      }
      case "create-database":
        values.name = step.name;
        values.appName = appNameFor(step.name);
        values.description = CREATED_MARK;
        values.like = step.like;
        if (step.image !== undefined) values.dockerImage = step.image;
        if (step.startup !== undefined) {
          // The start-up the restore gives the copy, in place of the original's: what runs a command or steers a
          // recovery is left out of it. The original's own settings may hold a secret: shown on request only.
          if (step.startup.channel !== "arguments") {
            throw new Error("Manual mode gives a database its start-up through its arguments only.");
          }
          if (step.startup.command !== undefined) values.command = Secret.of(step.startup.command.join(" "));
          // One argument per line, as the platform's form takes them: an argument may hold a space.
          values.arguments = Secret.of(step.startup.arguments.join("\n"));
          files.push(...environmentFile(step.startup.environment ?? []));
        }
        asks = ["database", "dataVolumes", "host", "image"];
        break;
      case "run-job": {
        const { job } = step;
        const database = known[handleKey(job.database)] ?? {};
        const usesImage = job.tasks.some((task) => task.image === "database");
        const usesVolume = job.tasks.some((task) => task.dataVolumePath !== undefined);
        if (usesImage && database.image === undefined) missing.add("image");
        if (usesVolume && database.dataVolumes?.[0] === undefined) missing.add("dataVolumes");
        const image = database.image ?? MISSING;
        const dataVolume = database.dataVolumes?.[0] ?? MISSING;
        const rendered = renderJob(job, { image, dataVolume });
        values.name = job.name;
        values.appName = appNameFor(job.name);
        values.description = CREATED_MARK;
        // On the database's server, in its environment, as `apply` creates it.
        setServer(values, serverValue(database, missing));
        values.nextTo = handleKey(job.database);
        files.push(...environmentFile(rendered.environment));
        if (usesVolume) {
          // The person first deploys the helper that creates the data volume, then deletes it without its volumes.
          message = MESSAGES["run-job-with-data-volume"];
          values.volumeHelper = volumeHelperName(job.name);
          files.push({ name: "volume.compose.yml", content: renderVolumeHelper(image, dataVolume).composeFile });
        }
        files.push({ name: "compose.yml", content: rendered.composeFile });
        break;
      }
      case "delete-job":
      case "delete-agent":
        values.name = step.name;
        // On the server the step names, where the service ran: one of that name elsewhere is not this one.
        setServer(values, serverShown(step.server));
        values.deleteVolumes = "true";
        break;
      case "deploy-agent": {
        if (step.replaces === true) message = MESSAGES["replace-agent"];
        const rendered = renderAgent(step.agent.image, step.agent.settings);
        values.name = step.agent.name;
        values.appName = appNameFor(step.agent.name);
        values.description = CREATED_MARK;
        setServer(values, serverShown(step.agent.server));
        values.environment = step.agent.placeRef ?? this.#options.agentEnvironment ?? MISSING;
        files.push(...environmentFile(rendered.environment));
        files.push({ name: "compose.yml", content: rendered.composeFile });
        break;
      }
    }
    return { message, values, files, asks, missing: [...missing] };
  }
}

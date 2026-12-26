// What the adapter reads of Dokploy: its services (PostgreSQL databases and compose services), their containers,
// deployments and logs, narrowed from responses that openapi.json does not describe (architecture, section 5.5).

import { type NotCopiedSetting, Secret } from "@pitrus/core";

import { type DokployClient, DokployError, type UndescribedInputs } from "./client.js";
import { type Json, optionalText, record, records, text, texts } from "./json.js";
import { PLATFORM_NETWORK } from "./names.js";

/**
 * The settings of a database that a restored database copies (architecture, section 4.5): what makes it run, never
 * what would collide with it (its published port, its Swarm labels, its other volumes and host folders).
 */
export const COPIED_SETTINGS = [
  "command",
  "args",
  "env",
  "memoryReservation",
  "memoryLimit",
  "cpuReservation",
  "cpuLimit",
  "healthCheckSwarm",
  "restartPolicySwarm",
  "placementSwarm",
  "updateConfigSwarm",
  "rollbackConfigSwarm",
  "modeSwarm",
  "networkSwarm",
  "stopGracePeriodSwarm",
  "ulimitsSwarm",
  "networkIds",
  "detachDokployNetwork",
  "shmSize",
  "logDriverSwarm",
] as const;

/**
 * The settings a copy takes that openapi.json does not describe (`UndescribedInputs`), by the name the seam reports
 * one under when Dokploy did not keep it (`StepOutcome.notCopied`).
 */
export const UNDESCRIBED_SETTINGS = {
  shmSize: "shared-memory-size",
  logDriverSwarm: "container-log-driver",
} as const satisfies Record<keyof UndescribedInputs["postgres.update"], NotCopiedSetting>;

/** A mount of a Dokploy service. */
export interface Mount {
  readonly mountId: string;
  readonly type: string;
  readonly mountPath: string;
  readonly volumeName: string | undefined;
  readonly filePath: string | undefined;
  /** The content of a mounted file: a secret, since a user's file may hold credentials. */
  readonly content: Secret | undefined;
}

/** A PostgreSQL service of Dokploy, as `postgres.one` gives it. */
export interface PostgresService {
  readonly postgresId: string;
  readonly name: string;
  readonly appName: string;
  readonly description: string | undefined;
  readonly image: string;
  readonly databaseName: string;
  readonly databaseUser: string;
  /** The main password: a secret, which no log, error or test snapshot shows. */
  readonly databasePassword: Secret | undefined;
  readonly args: readonly string[];
  readonly environmentId: string;
  readonly serverId: string | undefined;
  /**
   * The name of its remote server, `undefined` on the panel's own server. Only the name is kept of the row Dokploy
   * loads with the database (`server: true`), which also holds the token of the server's monitoring.
   */
  readonly serverName: string | undefined;
  /** Dokploy's `applicationStatus`: `idle`, `running` (deploying), `done` or `error`. */
  readonly applicationStatus: string;
  readonly place: readonly string[];
  readonly mounts: readonly Mount[];
  /**
   * Whether the database joins `dokploy-network`, by which jobs and the agent reach it: a `networkSwarm` Dokploy is
   * given replaces every network (`resolveServiceNetworks`), even empty; without one, the database joins it unless
   * `detachDokployNetwork`.
   */
  readonly onPlatformNetwork: boolean;
  /**
   * The variables of its project and of its environment, as Dokploy stores them (`env` of each), which its own `env`
   * refers to as `${{project.NAME}}` and `${{environment.NAME}}`: secrets, which no log shows.
   */
  readonly sharedVariables: { readonly project: Secret; readonly environment: Secret };

  /**
   * The settings a restored database copies, and only those: the rest of Dokploy's answer holds secrets (the
   * variables of the project and the environment, the content of mounted files, the main password).
   */
  readonly raw: Json;
}

/** A compose service of Dokploy, as `compose.one` gives it. */
export interface ComposeService {
  readonly composeId: string;
  readonly name: string;
  readonly appName: string;
  readonly description: string | undefined;
  /** Where Dokploy takes the compose file from: `raw`, the file it holds; otherwise a Git provider. */
  readonly sourceType: string | undefined;
  readonly composeFile: string;
  readonly env: string;
  readonly environmentId: string;
  readonly serverId: string | undefined;
}

/** A container of a compose service. */
export interface Container {
  readonly containerId: string;
  readonly name: string;
  /** Docker's state: `created`, `running`, `exited`, `dead`... */
  readonly state: string;
}

/** A deployment of a compose service. */
export interface Deployment {
  readonly deploymentId: string;
  /** `running`, `done`, `error`, or `cancelled`. */
  readonly status: string;
  readonly description: string;
  readonly createdAt: string;
}

/** A service as `project.all` lists it: its identifier, its name and its environment. */
export interface Listed {
  readonly id: string;
  readonly name: string;
  readonly environmentId: string;
}

/** The services a key sees. */
export interface Listing {
  readonly postgres: readonly Listed[];
  readonly compose: readonly Listed[];
  /** The environments the key sees, by their identifier. */
  readonly environments: ReadonlySet<string>;
}

/**
 * What Dokploy answers, with a 404, for a service that does not exist: `assertServiceInOrganization`, then
 * `findPostgresById` and `findComposeById`. Any other 404 (a route this release does not have, a proxy) says nothing
 * of the service.
 */
const SERVICE_NOT_FOUND = /^(?:Service|Postgres|Compose) not found$/u;

/**
 * Why a service is not there for the key: Dokploy answers 404 for a service that does not exist (`gone`), and 401
 * for one the key's user was not given (`hidden`), as it does for a key it refuses, which the reader then tells apart.
 */
export type Absent = "gone" | "hidden";

/** Dokploy refuses the key: it is wrong, expired or deleted. Nothing read with it can be trusted to be absent. */
export class DokployKeyRefused extends Error {
  constructor() {
    super("Dokploy refuses the key: it is wrong, expired or deleted.");
    this.name = "DokployKeyRefused";
  }
}

function refused(error: unknown): boolean {
  return error instanceof DokployError && (error.status === 401 || error.status === 403);
}

/** Splits a container's logs into lines, without the timestamp Docker puts first. */
export function logLines(logs: unknown): string[] {
  const textLogs = typeof logs === "string" ? logs : "";
  return textLogs
    .split("\n")
    .map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T\S+Z /u, "").replace(/\r$/u, ""))
    .filter((line, index, lines) => line.length > 0 || index < lines.length - 1);
}

function mountOf(value: Json): Mount {
  return {
    mountId: text(value, "mountId"),
    type: text(value, "type"),
    mountPath: text(value, "mountPath"),
    volumeName: optionalText(value, "volumeName"),
    filePath: optionalText(value, "filePath"),
    ...fileContent(value),
  };
}

function postgresOf(value: Json): PostgresService {
  const environment = record(value.environment, "environment of a database");
  const project = record(environment.project, "project of a database");
  return {
    postgresId: text(value, "postgresId"),
    name: text(value, "name"),
    appName: text(value, "appName"),
    description: optionalText(value, "description"),
    image: text(value, "dockerImage"),
    databaseName: text(value, "databaseName"),
    databaseUser: text(value, "databaseUser"),
    ...password(value),
    args: texts(value.args),
    environmentId: text(value, "environmentId"),
    serverId: optionalText(value, "serverId"),
    serverName: serverNameOf(value),
    applicationStatus: text(value, "applicationStatus"),
    place: [text(project, "name"), text(environment, "name")],
    mounts: records(value.mounts).map(mountOf),
    onPlatformNetwork: onPlatformNetwork(value),
    sharedVariables: {
      project: Secret.of(optionalText(project, "env") ?? ""),
      environment: Secret.of(optionalText(environment, "env") ?? ""),
    },
    raw: Object.fromEntries(COPIED_SETTINGS.filter((name) => name in value).map((name) => [name, value[name]])),
  };
}

/**
 * The name of a database's remote server, from the server's row Dokploy loads with it: that field alone. Its
 * `serverId` when the row gives no name, so that a remote server is never shown as the panel's own.
 */
function serverNameOf(value: Json): string | undefined {
  const serverId = optionalText(value, "serverId");
  if (serverId === undefined) return undefined;
  const server = value.server;
  const name = typeof server === "object" && server !== null ? (server as Json).name : undefined;
  return typeof name === "string" && name.trim().length > 0 ? name : serverId;
}

function onPlatformNetwork(value: Json): boolean {
  if (Array.isArray(value.networkSwarm)) {
    return records(value.networkSwarm).some((network) => network.Target === PLATFORM_NETWORK);
  }
  return value.detachDokployNetwork !== true;
}

function fileContent(value: Json): { content: Secret | undefined } {
  const field = optionalText(value, "content");
  return { content: field === undefined ? undefined : Secret.of(field) };
}

function password(value: Json): { databasePassword: Secret | undefined } {
  const field = optionalText(value, "databasePassword");
  return { databasePassword: field === undefined ? undefined : Secret.of(field) };
}

function composeOf(value: Json): ComposeService {
  return {
    composeId: text(value, "composeId"),
    name: text(value, "name"),
    appName: text(value, "appName"),
    description: optionalText(value, "description"),
    sourceType: optionalText(value, "sourceType"),
    composeFile: optionalText(value, "composeFile") ?? "",
    env: optionalText(value, "env") ?? "",
    environmentId: text(value, "environmentId"),
    serverId: optionalText(value, "serverId"),
  };
}

/** The container Dokploy's set-up runs on every server it prepares (`docker run --name dokploy-traefik`). */
export const SERVER_SENTINEL = "dokploy-traefik";

function containersOf(answer: unknown): Container[] {
  return records(answer).map((item) => ({
    containerId: text(item, "containerId"),
    name: text(item, "name"),
    state: text(item, "state"),
  }));
}

/** Reads Dokploy for the adapter. */
export class DokployReader {
  readonly client: DokployClient;

  constructor(client: DokployClient) {
    this.client = client;
  }

  /**
   * Checks the key, once Dokploy answered 401 or 403: `settings.getDokployVersion` answers any key Dokploy accepts.
   * @throws DokployKeyRefused If Dokploy refuses the key itself.
   */
  async checkKey(): Promise<void> {
    try {
      await this.client.get("settings.getDokployVersion", {});
    } catch (error) {
      if (refused(error)) throw new DokployKeyRefused();
      throw error;
    }
  }

  /**
   * What a refusal of a service means: it does not exist, the key's user was not given it, or Dokploy refuses the key.
   * A 404 without Dokploy's message for a missing service is an error, never a deleted service.
   */
  async #absent(error: unknown): Promise<Absent> {
    if (error instanceof DokployError && error.status === 404) {
      if (SERVICE_NOT_FOUND.test(error.detail)) return "gone";
      throw new Error(`Dokploy answers ${error.route} with 404 without saying the service does not exist.`, {
        cause: error,
      });
    }
    if (refused(error)) {
      await this.checkKey();
      return "hidden";
    }
    throw error;
  }

  /** The PostgreSQL and compose services of every environment the key sees. */
  async list(): Promise<Listing> {
    let projects: unknown;
    try {
      projects = await this.client.get("project.all", {});
    } catch (error) {
      if (refused(error)) throw new DokployKeyRefused();
      throw error;
    }
    const postgres: Listed[] = [];
    const compose: Listed[] = [];
    const environments = new Set<string>();
    for (const project of records(projects)) {
      for (const environment of records(project.environments)) {
        const environmentId = text(environment, "environmentId");
        environments.add(environmentId);
        for (const item of records(environment.postgres)) {
          postgres.push({ id: text(item, "postgresId"), name: text(item, "name"), environmentId });
        }
        for (const item of records(environment.compose)) {
          compose.push({ id: text(item, "composeId"), name: text(item, "name"), environmentId });
        }
      }
    }
    return { postgres, compose, environments };
  }

  /** A PostgreSQL service, or why the key does not get it. */
  async postgres(postgresId: string): Promise<PostgresService | Absent> {
    try {
      return postgresOf(record(await this.client.get("postgres.one", { postgresId }), "database"));
    } catch (error) {
      return this.#absent(error);
    }
  }

  /**
   * The PostgreSQL service of a name, why the key does not get it, or `unlisted` with the environments the key sees
   * if it lists none: a service the key's user was not given is not listed either, nor one in an environment the key
   * no longer sees. Two services of the same name are an error.
   */
  async postgresByName(name: string): Promise<PostgresService | Absent | { readonly unlisted: ReadonlySet<string> }> {
    const listing = await this.list();
    const found = listing.postgres.filter((item) => item.name === name);
    if (found.length > 1) {
      throw new Error("Two databases the key sees have the same name.");
    }
    return found[0] === undefined ? { unlisted: listing.environments } : this.postgres(found[0].id);
  }

  /** A compose service, or why the key does not get it. */
  async compose(composeId: string): Promise<ComposeService | Absent> {
    try {
      return composeOf(record(await this.client.get("compose.one", { composeId }), "compose service"));
    } catch (error) {
      return this.#absent(error);
    }
  }

  /** The compose service of a name, or `undefined`. Two services of the same name are an error. */
  async composeByName(name: string): Promise<ComposeService | undefined> {
    const found = (await this.list()).compose.filter((item) => item.name === name);
    if (found.length > 1) {
      throw new Error("Two compose services the key sees have the same name.");
    }
    if (found[0] === undefined) return undefined;
    const compose = await this.compose(found[0].id);
    return typeof compose === "string" ? undefined : compose;
  }

  /** The compose services the key sees whose name starts with a prefix. */
  async composesStartingWith(prefix: string): Promise<ComposeService[]> {
    const services: ComposeService[] = [];
    for (const item of (await this.list()).compose.filter((listed) => listed.name.startsWith(prefix))) {
      const compose = await this.compose(item.id);
      if (typeof compose !== "string") services.push(compose);
    }
    return services;
  }

  /**
   * The remote servers the key's user may deploy to, with the name Dokploy shows each by: `server.withSSHKey`, which
   * Dokploy opens to a member, where `server.all` is refused to one. A build server is left out: it runs no service.
   * The address of each row is never kept. Empty when Dokploy refuses the route, which a release that closes it would
   * do.
   */
  async remoteServerNames(): Promise<{ readonly serverId: string; readonly name: string }[]> {
    try {
      return records(await this.client.get("server.withSSHKey", {}))
        .filter((item) => item.serverType !== "build")
        .map((item) => ({
          serverId: text(item, "serverId"),
          name: optionalText(item, "name") ?? text(item, "serverId"),
        }));
    } catch (error) {
      if (refused(error)) return [];
      throw error;
    }
  }

  /**
   * Whether Dokploy reached the Docker of a remote server. `docker.getContainersByAppNameMatch` answers an empty list
   * on any failure there (SSH refused, a key refused, Docker stopped): an empty list proves nothing until the same
   * route, on the same server, shows the container Dokploy's set-up puts on every server it prepares. The route lists
   * stopped containers too (`docker ps -a`).
   */
  async reaches(serverId: string): Promise<boolean> {
    const found = await this.containersStartingWith(SERVER_SENTINEL, serverId);
    return found.some((container) => container.name === SERVER_SENTINEL);
  }

  /**
   * The containers whose name starts with a prefix, on a server (the panel's own without one). Without `appType`,
   * the route matches the containers' names; Pitrus names hold letters, digits and hyphens only.
   */
  async containersStartingWith(prefix: string, serverId: string | undefined): Promise<Container[]> {
    const answer = await this.client.get("docker.getContainersByAppNameMatch", {
      appName: prefix,
      ...(serverId === undefined ? {} : { serverId }),
    });
    return containersOf(answer).filter((container) => container.name.startsWith(prefix));
  }

  /** The containers of a compose service: those of its compose project, which Dokploy names after its `appName`. */
  async containers(compose: ComposeService): Promise<Container[]> {
    const answer = await this.client.get("docker.getContainersByAppNameMatch", {
      appName: compose.appName,
      appType: "docker-compose",
      ...(compose.serverId === undefined ? {} : { serverId: compose.serverId }),
    });
    return containersOf(answer).filter((container) => container.name.startsWith(`${compose.appName}-`));
  }

  /** The deployments of a compose service, the latest first. */
  async deployments(composeId: string): Promise<Deployment[]> {
    return records(await this.client.get("deployment.allByCompose", { composeId }))
      .map((item) => ({
        deploymentId: text(item, "deploymentId"),
        status: text(item, "status"),
        description: optionalText(item, "description") ?? "",
        createdAt: text(item, "createdAt"),
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** The last lines of a container's logs. */
  async containerLogs(compose: ComposeService, containerId: string, lines: number): Promise<string[]> {
    return logLines(
      await this.client.get("compose.readLogs", { composeId: compose.composeId, containerId, tail: lines }),
    );
  }

  /** The last lines of a database's logs. */
  async postgresLogs(postgresId: string, lines: number): Promise<string[]> {
    return logLines(await this.client.get("postgres.readLogs", { postgresId, tail: lines }));
  }
}

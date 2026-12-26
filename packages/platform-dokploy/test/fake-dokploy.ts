// A Dokploy in memory behind `fetch`, for the offline tests of the adapter: the routes the adapter calls, with the
// behaviors of Dokploy v0.31.13 it relies on (docs/adr/0014-dokploy-adapter.md, architecture section 5.5):
// - 404 for a service that does not exist, 401 for one the key's user was not given and for a key it refuses;
// - an `appName` suffixed with 6 characters, a data volume that exists only once something mounts it, a database
//   deleted without its volume, a compose service deleted before its containers;
// - deployments of compose services run from a queue, which `sleep` moves on, on the fake's own clock.
// A job's tasks run as the wrapper of compose-file.ts runs them, their scripts in a small subset of the shell (see
// `#runScript`). Calls can be interrupted after a POST has taken effect, as if the answer were lost.

import { JOB_RESULT_MARKER } from "@pitrus/core";

import {
  INTERRUPTED_CODE,
  INTERRUPTED_MARKER,
  SKIPPED_CODE,
  SKIPPED_MARKER,
  WRAPPER_SCRIPT,
} from "../src/compose-file.js";
import { GENERATED_FROM } from "../src/generated/routes.js";

/** The key the fake accepts, until it is revoked. */
export const FAKE_KEY = "fake-dokploy-key";
export const FAKE_ENVIRONMENT = "environment-1";

/** What a fetch throws when an answer is lost on its way, or a call never reaches the fake: no answer. */
export class FakeDokployInterruption extends Error {
  constructor() {
    super("The fake Dokploy's answer was lost.");
    this.name = "FakeDokployInterruption";
  }
}

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Input = Record<string, unknown>;

export interface FakeMount {
  readonly mountId: string;
  readonly type: "volume" | "file";
  readonly mountPath: string;
  readonly volumeName?: string;
  readonly filePath?: string;
  content?: string;
}

export interface FakePostgres {
  readonly postgresId: string;
  name: string;
  readonly appName: string;
  description: string | null;
  readonly dockerImage: string;
  readonly databaseName: string;
  readonly databaseUser: string;
  readonly databasePassword: string;
  readonly environmentId: string;
  /** Its remote server, or `null` on the panel's own server. */
  readonly serverId: string | null;
  applicationStatus: "idle" | "running" | "done" | "error";
  /** When a stop Dokploy accepted takes effect, while it has not yet: the database runs until then. */
  stopsAt?: number;
  readonly mounts: FakeMount[];
  /** The other fields, as `postgres.update` sets them: `args`, `env`, `memoryLimit`... */
  readonly settings: Record<string, unknown>;
  deployed: boolean;
}

export interface FakeCompose {
  readonly composeId: string;
  readonly name: string;
  readonly appName: string;
  readonly environmentId: string;
  readonly serverId: string | null;
  description: string | null;
  /** `github` at its creation, as Dokploy's own default, until a file is given (`raw`). */
  sourceType: string;
  composeFile: string;
  env: string;
}

export interface FakeDeployment {
  readonly deploymentId: string;
  readonly composeId: string;
  status: "running" | "done" | "error";
  readonly description: string;
  readonly createdAt: string;
}

export interface FakeContainer {
  readonly containerId: string;
  readonly name: string;
  /** The compose project, Dokploy's `appName` of the service. */
  readonly project: string;
  /** The server whose Docker runs it, `null` for the panel's own. */
  readonly server: string | null;
  state: "running" | "exited";
  readonly logs: string[];
}

/** The container Dokploy's set-up runs on every remote server, outside any compose project. */
const SENTINEL: Omit<FakeContainer, "containerId" | "server"> = {
  name: "dokploy-traefik",
  project: "",
  state: "running",
  logs: [],
};

export interface FakeVolume {
  readonly files: Map<string, string>;
  /** The compose project that created it, whose deletion with its volumes removes it. */
  readonly project: string | undefined;
  /** The server whose Docker holds it, `null` for the panel's own. */
  readonly server: string | null;
}

/** The key of a volume in `FakeDokploy.volumes`: its name alone on the panel's server, `<serverId>/<name>` elsewhere. */
export function volumeKey(server: string | null, name: string): string {
  return server === null ? name : `${server}/${name}`;
}

/** A service of a compose file, as the fake reads the files the adapter writes. */
interface ComposeServiceFile {
  readonly name: string;
  readonly entrypoint: readonly string[];
  readonly restart: string;
  readonly environment: Map<string, string>;
  /** `volume:path` */
  readonly volumes: readonly string[];
  readonly configs: Map<string, string>;
}

interface ComposeFile {
  readonly configs: Map<string, string>;
  readonly services: readonly ComposeServiceFile[];
  readonly volumes: Map<string, { external: boolean; name: string | undefined }>;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"')) {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "string") throw new Error("Not a string.");
    return parsed;
  }
  return trimmed;
}

function flowList(value: string): string[] {
  const parsed: unknown = JSON.parse(value.trim());
  if (!Array.isArray(parsed)) throw new Error("Not a list.");
  return parsed.map((item) => String(item));
}

/** Compose's interpolation: `$$` is `$`, `${NAME}` the service's environment. */
function interpolate(value: string, env: ReadonlyMap<string, string>): string {
  return value.replace(/\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)\}/gu, (match, name: string | undefined) =>
    match === "$$" ? "$" : (env.get(name ?? "") ?? ""),
  );
}

/** Reads the compose files the adapter writes, and nothing more. */
function parseCompose(text: string, env: ReadonlyMap<string, string>): ComposeFile {
  const configs = new Map<string, string>();
  const services: ComposeServiceFile[] = [];
  const volumes = new Map<string, { external: boolean; name: string | undefined }>();
  let section = "";
  let key = "";
  let field = "";
  let service: ComposeServiceFile | undefined;
  let configSource = "";
  for (const line of text.split("\n")) {
    if (line.startsWith("#") || line.trim().length === 0) continue;
    const top = /^([a-z]+):$/u.exec(line);
    if (top !== null) {
      section = top[1] ?? "";
      continue;
    }
    const second = /^ {2}([A-Za-z0-9_-]+):(?: (.*))?$/u.exec(line);
    if (second !== null) {
      key = second[1] ?? "";
      field = "";
      if (section === "services") {
        service = {
          name: key,
          entrypoint: [],
          restart: "",
          environment: new Map(),
          volumes: [],
          configs: new Map(),
        };
        services.push(service);
      }
      if (section === "volumes") volumes.set(key, { external: false, name: undefined });
      continue;
    }
    const third = /^ {4}([A-Za-z_]+):(?: (.*))?$/u.exec(line);
    if (third !== null) {
      field = third[1] ?? "";
      const value = third[2];
      if (section === "configs" && field === "content" && value !== undefined) {
        configs.set(key, interpolate(unquote(value), env));
      } else if (section === "volumes") {
        const volume = volumes.get(key);
        if (volume !== undefined && field === "external") volume.external = value === "true";
        if (volume !== undefined && field === "name" && value !== undefined) {
          volume.name = interpolate(unquote(value), env);
        }
      } else if (section === "services" && service !== undefined && value !== undefined) {
        if (field === "entrypoint") (service.entrypoint as string[]).push(...flowList(value));
        if (field === "restart") (service as { restart: string }).restart = unquote(value);
        if (field === "volumes") (service.volumes as string[]).push(...flowList(value));
      }
      continue;
    }
    if (section !== "services" || service === undefined) continue;
    const item = /^ {6}- (.*)$/u.exec(line);
    const entry = /^ {6}([A-Za-z_][A-Za-z0-9_]*): (.*)$/u.exec(line);
    const target = /^ {8}target: (.*)$/u.exec(line);
    if (field === "volumes" && item !== null) {
      (service.volumes as string[]).push(unquote(item[1] ?? ""));
    } else if (field === "environment" && entry !== null) {
      service.environment.set(entry[1] ?? "", interpolate(unquote(entry[2] ?? ""), env));
    } else if (field === "configs" && item !== null) {
      configSource = (item[1] ?? "").replace(/^source: /u, "");
    } else if (field === "configs" && target !== null) {
      service.configs.set(target[1] ?? "", configSource);
    }
  }
  return { configs, services, volumes };
}

/** The variables of a service's environment as Dokploy keeps them: `NAME='value'` or `NAME=value` lines. */
function parseEnvironment(text: string): Map<string, string> {
  const env = new Map<string, string>();
  for (const line of text.split("\n")) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/u.exec(line);
    if (match === null) continue;
    const value = match[2] ?? "";
    env.set(match[1] ?? "", /^'.*'$/u.test(value) ? value.slice(1, -1) : value);
  }
  return env;
}

const PRINTF = /^printf '%s' '([^']*)' > '([^']*)'$/u;
const TEST_CAT = /^test "\$\(cat '([^']*)'\)" = '([^']*)'$/u;
const TEST_VARIABLE = /^test "\$([A-Za-z_][A-Za-z0-9_]*)" = '([^']*)'$/u;
const ECHO = /^echo '([^']*)'$/u;
const EXIT = /^exit (\d{1,3})$/u;
const FIND_DELETE = /^find (\S+) -mindepth 1 -delete$/u;
const TEST_EMPTY = /^test -z "\$\(ls -A (\S+)\)"$/u;
const SERVED = /^pitrus-fake-served '([^']*)' '([^']*)' '([^']*)'$/u;

/**
 * The token of a remote server's monitoring, which `postgres.one` hands over with the server's row (`server: true`):
 * the adapter keeps only the server's name, and no log or error may show it.
 */
export const SERVER_METRICS_TOKEN = "fake-metrics-token-of-the-server";

/** A Dokploy in memory. */
export class FakeDokploy {
  /** The remote servers, by `serverId`: their names. Each has its own Docker, volumes and `dokploy-network`. */
  readonly servers = new Map<string, string>();
  readonly postgres = new Map<string, FakePostgres>();
  readonly composes = new Map<string, FakeCompose>();
  readonly deployments: FakeDeployment[] = [];
  readonly containers: FakeContainer[] = [];
  readonly volumes = new Map<string, FakeVolume>();
  /** Every call, as `GET route` or `POST route`. */
  readonly calls: string[] = [];
  /** How many times the script of each task ran, by `<job>/<task>`. */
  readonly runs = new Map<string, number>();
  /** The keys it accepts. */
  readonly keys = new Set([FAKE_KEY]);
  /** The services the key's user was not given. */
  readonly hidden = new Set<string>();
  /** The key's user lost access to the project: `project.all` lists nothing. */
  projectHidden = false;
  /** Routes this release would not have: Dokploy answers them 404, without saying any service is missing. */
  readonly missingRoutes = new Set<string>();
  /** Routes Dokploy refuses the key's user (403), as a release that closes one to a member would. */
  readonly refusedRoutes = new Set<string>();
  /**
   * Remote servers, by `serverId`, whose Docker Dokploy cannot reach: as in Dokploy, a search of their containers
   * answers an empty list, without an error. A server Dokploy reaches shows its `dokploy-traefik`, which Dokploy's
   * set-up runs on every server it prepares.
   */
  readonly unreachableServers = new Set<string>();
  /**
   * Settings `postgres.update` drops without an error, as a release whose schema no longer has them would, and
   * `composeFile` for `compose.update`.
   */
  readonly droppedSettings = new Set<string>();
  /** Images no registry has: a deployment that needs one fails, and leaves the containers that ran before it. */
  readonly missingImages = new Set<string>();
  /** `compose.delete` then leaves the service's containers, as when `docker compose down` fails. */
  downFails = false;
  /** The next `compose.deploy` is accepted, then lost. */
  loseNextDeploy = false;
  /** The release the panel tells, as Dokploy writes it. */
  release: string = GENERATED_FROM;
  /** How long a deployment waits in the queue. */
  queueDelayMs = 2_000;
  /**
   * How long a stop takes to take effect once `postgres.stop` answered: the database still runs meanwhile, as Docker
   * may still be stopping its container. `Infinity`: it never stops.
   */
  stopDelayMs = 0;
  #clock = 1_000_000;
  #ids = 0;
  #queue: { due: number; composeId: string; description: string }[] = [];
  #interruptAt: number | undefined;
  #interruptRoute: string | undefined;
  /** The routes whose next calls take effect and lose their answer, with how many. */
  readonly #lost = new Map<string, number>();
  /** The routes whose next calls never reach the fake, with how many. */
  readonly #dropped = new Map<string, number>();

  /** The `fetch` of the fake, for `DokployPlatform`. */
  readonly fetch: typeof fetch = (input, init) => Promise.resolve().then(() => this.#answer(input, init));

  /** The `sleep` of the fake: moves its clock, and its queue. */
  readonly sleep = (ms: number): Promise<void> => {
    this.#clock += ms;
    this.#moveQueue();
    return Promise.resolve();
  };

  readonly now = (): number => this.#clock;

  /**
   * The `count`-th POST from now takes effect, then Pitrus stops there: it gets an error that no call tries again
   * (500), as a step left at that call, which a resumed one carries on.
   */
  interruptAtPost(count: number): void {
    this.#interruptAt = count;
  }

  /** The next POST to a route takes effect, then Pitrus stops there, as with `interruptAtPost`. */
  interruptAtRoute(route: string): void {
    this.#interruptRoute = route;
  }

  /** The next `times` calls to a route take effect, then their answer is lost on its way (no answer). */
  loseAnswersOf(route: string, times = 1): void {
    this.#lost.set(route, times);
  }

  /** The next `times` calls to a route never reach the fake: nothing happens, and no answer comes. */
  dropCallsTo(route: string, times = 1): void {
    this.#dropped.set(route, times);
  }

  /** Counts a call down in one of the maps of the routes: whether it applies to this one. */
  #countDown(routes: Map<string, number>, route: string): boolean {
    const left = routes.get(route);
    if (left === undefined) return false;
    if (left <= 1) routes.delete(route);
    else routes.set(route, left - 1);
    return true;
  }

  /** The POSTs made so far. */
  posts(): string[] {
    return this.calls.filter((call) => call.startsWith("POST "));
  }

  /** Attaches a remote server, under a name: its `serverId`. */
  addServer(name: string): string {
    const serverId = this.#id("server");
    this.servers.set(serverId, name);
    return serverId;
  }

  /** A database the user made, deployed or not, on the panel's server or on a remote one. */
  addPostgres(fields: {
    name: string;
    deployed: boolean;
    settings?: Record<string, unknown>;
    serverId?: string;
  }): FakePostgres {
    const database = this.#createPostgres({
      ...(fields.serverId === undefined ? {} : { serverId: fields.serverId }),
      name: fields.name,
      appName: fields.name,
      description: "The user's.",
      databaseName: "app",
      databaseUser: "app",
      databasePassword: "user password",
      dockerImage: "postgres:18",
      environmentId: FAKE_ENVIRONMENT,
    });
    Object.assign(database.settings, fields.settings);
    if (fields.deployed) this.#deployPostgres(database);
    return database;
  }

  /** A compose service the user made and deployed from a file Dokploy holds. */
  addCompose(fields: { name: string; composeFile: string; sourceType?: string; serverId?: string }): FakeCompose {
    const compose: FakeCompose = {
      composeId: this.#id("compose"),
      name: fields.name,
      appName: `${fields.name}-${this.#suffix()}`,
      environmentId: FAKE_ENVIRONMENT,
      serverId: this.#server(fields.serverId),
      description: "The user's.",
      sourceType: fields.sourceType ?? "raw",
      composeFile: fields.composeFile,
      env: "",
    };
    this.composes.set(compose.composeId, compose);
    this.#up(compose);
    return compose;
  }

  /** The identifier of the container a compose service runs in. */
  containerOf(compose: FakeCompose): string {
    return this.containers.find((item) => item.project === compose.appName)?.containerId ?? "";
  }

  /** The files of a volume of a server (the panel's by default), or `undefined` if it does not exist. */
  volumeFiles(name: string, serverId: string | null = null): ReadonlyMap<string, string> | undefined {
    return this.volumes.get(volumeKey(serverId, name))?.files;
  }

  // The routes.

  #answer(input: string | URL | Request, init: RequestInit | undefined): Response {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const route = url.pathname.replace(/^\/api\//u, "");
    const method = init?.method ?? "GET";
    const headers = (init?.headers ?? {}) as Record<string, string>;
    this.calls.push(`${method} ${route}`);
    const json = (status: number, body: unknown): Response =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (!this.keys.has(headers["x-api-key"] ?? "")) {
      return json(401, { message: "Unauthorized" });
    }
    if (this.missingRoutes.has(route)) {
      return json(404, { message: "Not found" });
    }
    if (this.refusedRoutes.has(route)) {
      return json(403, { message: "Forbidden" });
    }
    if (this.#countDown(this.#dropped, route)) {
      throw new FakeDokployInterruption();
    }
    const values: Input =
      method === "GET"
        ? Object.fromEntries(url.searchParams.entries())
        : (JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Input);
    let body: unknown;
    try {
      body = this.#route(route, values);
    } catch (error) {
      if (error instanceof HttpError) return json(error.status, { message: error.message });
      throw error;
    }
    const stopped = (): Response => json(500, { message: "Pitrus stopped after this call took effect." });
    if (method === "POST" && route === this.#interruptRoute) {
      this.#interruptRoute = undefined;
      return stopped();
    }
    if (method === "POST" && this.#interruptAt !== undefined) {
      this.#interruptAt -= 1;
      if (this.#interruptAt === 0) {
        this.#interruptAt = undefined;
        return stopped();
      }
    }
    if (this.#countDown(this.#lost, route)) {
      throw new FakeDokployInterruption();
    }
    return json(200, body ?? null);
  }

  #route(route: string, input: Input): unknown {
    const id = (name: string): string => {
      const value = input[name];
      return typeof value === "string" ? value : "";
    };
    switch (route) {
      case "settings.getDokployVersion":
        return this.release;
      case "project.all":
        return this.#projects();
      case "postgres.one":
        return this.#postgresView(this.#visiblePostgres(id("postgresId")));
      case "postgres.create":
        return this.#postgresView(this.#createPostgres(input));
      case "postgres.update": {
        const database = this.#visiblePostgres(id("postgresId"));
        for (const [name, value] of Object.entries(input)) {
          if (name === "postgresId" || this.droppedSettings.has(name)) continue;
          if (name === "description") database.description = value as string | null;
          else if (name === "name") database.name = value as string;
          else database.settings[name] = value;
        }
        return true;
      }
      case "postgres.deploy":
        this.#deployPostgres(this.#visiblePostgres(id("postgresId")));
        return true;
      case "postgres.stop": {
        const database = this.#visiblePostgres(id("postgresId"));
        if (this.stopDelayMs === 0) database.applicationStatus = "idle";
        else database.stopsAt = this.#clock + this.stopDelayMs;
        return true;
      }
      case "postgres.remove":
        // Dokploy removes the service, never its volume.
        this.#visiblePostgres(id("postgresId"));
        this.postgres.delete(id("postgresId"));
        return true;
      case "postgres.readLogs": {
        const database = this.#visiblePostgres(id("postgresId"));
        return database.deployed
          ? "2026-12-19T10:00:00.000000000Z database system is ready to accept connections\n"
          : "";
      }
      case "mounts.create": {
        const database = this.#visiblePostgres(id("serviceId"));
        database.mounts.push({
          mountId: this.#id("mount"),
          type: "file",
          mountPath: id("mountPath"),
          filePath: id("filePath"),
          content: id("content"),
        });
        return true;
      }
      case "mounts.update":
        this.#mount(id("mountId")).content = id("content");
        return true;
      case "mounts.remove": {
        for (const database of this.postgres.values()) {
          const at = database.mounts.findIndex((mount) => mount.mountId === id("mountId"));
          if (at >= 0) database.mounts.splice(at, 1);
        }
        return true;
      }
      case "compose.one":
        return this.#visibleCompose(id("composeId"));
      case "compose.create": {
        const compose: FakeCompose = {
          composeId: this.#id("compose"),
          name: id("name"),
          appName: `${id("appName")}-${this.#suffix()}`,
          environmentId: id("environmentId"),
          serverId: this.#server(input.serverId),
          description: (input.description as string | undefined) ?? null,
          sourceType: "github",
          composeFile: "",
          env: "",
        };
        this.composes.set(compose.composeId, compose);
        return compose;
      }
      case "compose.update": {
        const compose = this.#visibleCompose(id("composeId"));
        if (typeof input.sourceType === "string") compose.sourceType = input.sourceType;
        if (typeof input.composeFile === "string" && !this.droppedSettings.has("composeFile")) {
          compose.composeFile = input.composeFile;
        }
        if (typeof input.env === "string") compose.env = input.env;
        if ("description" in input) compose.description = input.description as string | null;
        return true;
      }
      case "compose.deploy": {
        this.#visibleCompose(id("composeId"));
        if (this.loseNextDeploy) {
          this.loseNextDeploy = false;
        } else {
          this.#queue.push({
            due: this.#clock + this.queueDelayMs,
            composeId: id("composeId"),
            description: id("description"),
          });
        }
        return true;
      }
      case "compose.delete": {
        // The service first, then `docker compose down`, whose failure Dokploy ignores.
        const compose = this.#visibleCompose(id("composeId"));
        this.composes.delete(compose.composeId);
        if (!this.downFails) {
          for (let i = this.containers.length - 1; i >= 0; i--) {
            if (this.containers[i]?.project === compose.appName) this.containers.splice(i, 1);
          }
          if (input.deleteVolumes === true) {
            for (const [key, volume] of this.volumes) {
              if (volume.project === compose.appName && volume.server === compose.serverId) this.volumes.delete(key);
            }
          }
        }
        return true;
      }
      case "compose.readLogs": {
        const container = this.containers.find((item) => item.containerId === id("containerId"));
        if (container === undefined) throw new HttpError(404, "No such container.");
        const tail = Number(input.tail ?? 100);
        const lines = container.logs.slice(-tail);
        return lines.map((line) => `2026-12-19T10:00:00.000000000Z ${line}\n`).join("");
      }
      case "deployment.allByCompose":
        this.#visibleCompose(id("composeId"));
        return this.deployments.filter((item) => item.composeId === id("composeId"));
      case "server.withSSHKey":
        // What Dokploy gives a member: the identifier, the name and the address of each server.
        return [...this.servers].map(([serverId, name]) => ({ serverId, name, ipAddress: "192.0.2.10" }));
      case "docker.getContainersByAppNameMatch": {
        const appName = id("appName");
        // The Docker of the server given, the panel's without one: a remote server's containers are not there.
        const server = this.#server(input.serverId);
        if (server !== null && this.unreachableServers.has(server)) return [];
        const sentinel: FakeContainer[] =
          server === null ? [] : [{ ...SENTINEL, containerId: `traefik-${server}`, server }];
        return [...this.containers, ...sentinel]
          .filter((item) => item.server === server)
          .filter((item) =>
            input.appType === "docker-compose" ? item.project === appName : item.name.startsWith(appName),
          )
          .map((item) => ({ containerId: item.containerId, name: item.name, state: item.state }));
      }
      default:
        throw new HttpError(404, `The fake has no route ${route}.`);
    }
  }

  #id(kind: string): string {
    this.#ids += 1;
    return `${kind}-${String(this.#ids)}`;
  }

  /** An identifier as `docker ps` lists it: twelve hexadecimal digits, which Docker also names the host after. */
  #containerId(): string {
    this.#ids += 1;
    return (0xc0de_0000_0000 + this.#ids).toString(16);
  }

  #suffix(): string {
    this.#ids += 1;
    return `x${String(this.#ids).padStart(5, "0")}`;
  }

  #visiblePostgres(postgresId: string): FakePostgres {
    const database = this.postgres.get(postgresId);
    if (database === undefined) throw new HttpError(404, "Service not found");
    if (this.hidden.has(postgresId)) throw new HttpError(401, "You don't have access to this service");
    return database;
  }

  #visibleCompose(composeId: string): FakeCompose {
    const compose = this.composes.get(composeId);
    if (compose === undefined) throw new HttpError(404, "Service not found");
    if (this.hidden.has(composeId)) throw new HttpError(401, "You don't have access to this service");
    return compose;
  }

  #mount(mountId: string): FakeMount {
    for (const database of this.postgres.values()) {
      const mount = database.mounts.find((item) => item.mountId === mountId);
      if (mount !== undefined) return mount;
    }
    throw new HttpError(404, "Mount not found");
  }

  #projects(): unknown {
    if (this.projectHidden) return [];
    return [
      {
        projectId: "project-1",
        name: "fake",
        environments: [
          {
            environmentId: FAKE_ENVIRONMENT,
            name: "production",
            postgres: [...this.postgres.values()]
              .filter((item) => !this.hidden.has(item.postgresId))
              .map((item) => ({
                postgresId: item.postgresId,
                name: item.name,
                applicationStatus: item.applicationStatus,
              })),
            compose: [...this.composes.values()]
              .filter((item) => !this.hidden.has(item.composeId))
              .map((item) => ({ composeId: item.composeId, name: item.name })),
          },
        ],
      },
    ];
  }

  #postgresView(database: FakePostgres): unknown {
    return {
      ...database.settings,
      postgresId: database.postgresId,
      name: database.name,
      appName: database.appName,
      description: database.description,
      dockerImage: database.dockerImage,
      databaseName: database.databaseName,
      databaseUser: database.databaseUser,
      databasePassword: database.databasePassword,
      environmentId: database.environmentId,
      serverId: database.serverId,
      // Dokploy loads the whole row of the server (`server: true`), its monitoring's token included.
      server:
        database.serverId === null
          ? null
          : {
              serverId: database.serverId,
              name: this.servers.get(database.serverId),
              ipAddress: "192.0.2.10",
              username: "root",
              serverStatus: "active",
              serverType: "deploy",
              // The settings of Dokploy's monitoring agent, since v0.31.13 (`metricsConfig` before).
              agentConfig: {
                url: "https://panel.invalid/api/agent/metrics",
                token: SERVER_METRICS_TOKEN,
                interval: 60,
                headers: "",
                retentionDays: 30,
                thresholds: { cpu: 0, memory: 0 },
              },
            },
      applicationStatus: database.applicationStatus,
      // Dokploy's findPostgresById also loads the shared variables of the project and the environment.
      environment: {
        environmentId: database.environmentId,
        name: "production",
        env: "SHARED_TOKEN=environment-secret",
        project: { name: "fake", env: "SHARED_TOKEN=project-secret" },
      },
      mounts: database.mounts.map((mount) => ({ ...mount })),
    };
  }

  #createPostgres(input: Input): FakePostgres {
    const appName = `${String(input.appName)}-${this.#suffix()}`;
    const database: FakePostgres = {
      postgresId: this.#id("postgres"),
      name: String(input.name),
      appName,
      description: (input.description as string | undefined) ?? null,
      dockerImage: String(input.dockerImage),
      databaseName: String(input.databaseName),
      databaseUser: String(input.databaseUser),
      databasePassword: String(input.databasePassword),
      environmentId: String(input.environmentId),
      serverId: this.#server(input.serverId),
      applicationStatus: "idle",
      mounts: [
        {
          mountId: this.#id("mount"),
          type: "volume",
          mountPath: "/var/lib/postgresql/18/docker",
          volumeName: `${appName}-data`,
        },
      ],
      settings: { args: null, env: null },
      deployed: false,
    };
    this.postgres.set(database.postgresId, database);
    return database;
  }

  /** Starts a database on its data volume, which `initdb` fills if it is empty. */
  #deployPostgres(database: FakePostgres): void {
    const name = database.mounts.find((mount) => mount.type === "volume")?.volumeName ?? "";
    const volume = this.#volume(name, undefined, database.serverId);
    if (volume.files.size === 0) volume.files.set("PG_VERSION", "18");
    database.applicationStatus = "done";
    database.deployed = true;
  }

  /** A volume of a server's Docker, created if it is missing: each server has volumes of its own. */
  #volume(name: string, project: string | undefined, server: string | null): FakeVolume {
    let volume = this.volumes.get(volumeKey(server, name));
    if (volume === undefined) {
      volume = { files: new Map(), project, server };
      this.volumes.set(volumeKey(server, name), volume);
    }
    return volume;
  }

  /** The `serverId` a route is given: a server of the organization, or `null` for the panel's own. */
  #server(value: unknown): string | null {
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string" || !this.servers.has(value)) throw new HttpError(401, "No access to this server.");
    return value;
  }

  // Deployments.

  #moveQueue(): void {
    for (const database of this.postgres.values()) {
      if (database.stopsAt !== undefined && database.stopsAt <= this.#clock) {
        database.applicationStatus = "idle";
        delete database.stopsAt;
      }
    }
    const due = this.#queue.filter((item) => item.due <= this.#clock);
    this.#queue = this.#queue.filter((item) => item.due > this.#clock);
    for (const item of due) {
      const compose = this.composes.get(item.composeId);
      if (compose === undefined) continue;
      const deployment: FakeDeployment = {
        deploymentId: this.#id("deployment"),
        composeId: compose.composeId,
        status: "running",
        description: item.description,
        createdAt: new Date(this.#clock).toISOString(),
      };
      this.deployments.push(deployment);
      deployment.status = this.#up(compose) ? "done" : "error";
    }
  }

  /** Whether a database that has not stopped runs on a data volume, on a server. */
  #runsOn(volume: string, server: string | null): boolean {
    return [...this.postgres.values()].some(
      (database) =>
        database.serverId === server &&
        database.applicationStatus !== "idle" &&
        database.mounts.some((mount) => mount.type === "volume" && mount.volumeName === volume),
    );
  }

  /** `docker compose up -d`: false if it fails, for an external volume or an image that does not exist. */
  #up(compose: FakeCompose): boolean {
    if ([...this.missingImages].some((image) => compose.composeFile.includes(image))) return false;
    const env = parseEnvironment(compose.env);
    const file = parseCompose(compose.composeFile, env);
    const volumeName = (key: string): string => file.volumes.get(key)?.name ?? `${compose.appName}_${key}`;
    for (const [key, volume] of file.volumes) {
      if (volume.external && !this.volumes.has(volumeKey(compose.serverId, volumeName(key)))) return false;
    }
    for (const [key] of file.volumes) this.#volume(volumeName(key), compose.appName, compose.serverId);
    for (let i = this.containers.length - 1; i >= 0; i--) {
      if (this.containers[i]?.project === compose.appName) this.containers.splice(i, 1);
    }
    if (compose.composeFile.startsWith("# pitrus-job ")) {
      this.#runJob(compose, file, volumeName);
    } else {
      for (const service of file.services) {
        this.containers.push({
          containerId: this.#containerId(),
          name: `${compose.appName}-${service.name}-1`,
          project: compose.appName,
          server: compose.serverId,
          state: service.restart === "unless-stopped" ? "running" : "exited",
          logs: [],
        });
      }
    }
    return true;
  }

  /**
   * Runs a job's tasks as their wrappers do: each after those it waits for, if they all exited with 0, and once: the
   * codes they leave stay in the job's control volume from one `up` to the next.
   */
  #runJob(compose: FakeCompose, file: ComposeFile, volumeName: (key: string) => string): void {
    const control = this.#volume(volumeName("control"), compose.appName, compose.serverId).files;
    const containers = new Map<string, FakeContainer>();
    for (const service of file.services) {
      const container: FakeContainer = {
        containerId: this.#containerId(),
        name: `${compose.appName}-${service.name}-1`,
        project: compose.appName,
        server: compose.serverId,
        state: "running",
        logs: [],
      };
      containers.set(service.name, container);
      this.containers.push(container);
    }
    let progress = true;
    const ended = new Set<string>();
    while (progress) {
      progress = false;
      for (const service of file.services) {
        if (ended.has(service.name)) continue;
        const [, wrapper, task = "", ...after] = service.entrypoint;
        const container = containers.get(service.name);
        if (container === undefined || wrapper !== "/pitrus/wrapper.sh") continue;
        if (after.some((before) => !control.has(before))) continue;
        ended.add(service.name);
        progress = true;
        container.state = "exited";
        if (!control.has(task) && control.has(`${task}.started`)) control.set(task, INTERRUPTED_CODE);
        const left = control.get(task);
        if (left !== undefined) {
          if (left === SKIPPED_CODE) container.logs.push("", `${SKIPPED_MARKER} ${task}`);
          else if (left === INTERRUPTED_CODE) container.logs.push("", `${INTERRUPTED_MARKER} ${task}`);
          else container.logs.push("", `${JOB_RESULT_MARKER} ${task} ${left}`);
          continue;
        }
        const failedBefore = after.find((before) => control.get(before) !== "0");
        if (failedBefore !== undefined) {
          control.set(task, SKIPPED_CODE);
          container.logs.push("", `${SKIPPED_MARKER} ${task} after ${failedBefore}`);
          continue;
        }
        const wrapperSource = service.configs.get("/pitrus/wrapper.sh") ?? "";
        const scriptSource = service.configs.get("/pitrus/task.sh") ?? "";
        control.set(`${task}.started`, "");
        const key = `${compose.name}/${task}`;
        this.runs.set(key, (this.runs.get(key) ?? 0) + 1);
        const run =
          file.configs.get(wrapperSource) === WRAPPER_SCRIPT
            ? this.#runScript(file.configs.get(scriptSource) ?? "", service, volumeName, compose.serverId)
            : { code: 127, logs: ["not the wrapper of compose-file.ts"] };
        container.logs.push(...run.logs);
        if (run.code === undefined) {
          container.logs.push("Killed");
          continue;
        }
        control.set(task, String(run.code));
        container.logs.push("", `${JOB_RESULT_MARKER} ${task} ${String(run.code)}`);
      }
    }
  }

  /**
   * Runs a task's script, one line at a time, in the subset of the shell the tests use: `set -e`, `true`, `false`,
   * `exit <n>`, `kill -KILL $$` (killed), `echo '<text>'`, `printf '%s' '<text>' > '<path>'`,
   * `test "$(cat '<path>')" = '<text>'`, `test "$NAME" = '<text>'`, `find <dir> -mindepth 1 -delete` (refused on the
   * data volume of a database that has not stopped), `test -z "$(ls -A <dir>)"`, and
   * `pitrus-fake-served '<host>' '<file>' '<text>'`, which succeeds if the database of that host (or name) runs on a
   * data volume holding that file. Anything else exits with 127.
   */
  #runScript(
    script: string,
    service: ComposeServiceFile,
    volumeName: (key: string) => string,
    server: string | null,
  ): { code: number | undefined; logs: string[] } {
    const mounts = service.volumes.map((item) => {
      const [key = "", path = ""] = item.split(":");
      const volume = volumeName(key);
      return { path, volume, files: this.#volume(volume, undefined, server).files };
    });
    const place = (path: string): { files: Map<string, string>; key: string; volume?: string } => {
      for (const mount of mounts) {
        if (path === mount.path || path.startsWith(`${mount.path}/`)) {
          return { files: mount.files, key: path.slice(mount.path.length + 1), volume: mount.volume };
        }
      }
      return { files: new Map(), key: path };
    };
    const logs: string[] = [];
    let errexit = false;
    let status = 0;
    for (const raw of script.split("\n")) {
      const line = raw.trim();
      if (line.length === 0 || line.startsWith("#")) continue;
      let match: RegExpExecArray | null;
      if (line === "set -e") {
        errexit = true;
        status = 0;
      } else if (line === "true") {
        status = 0;
      } else if (line === "false") {
        status = 1;
      } else if (line === "kill -KILL $$") {
        return { code: undefined, logs };
      } else if ((match = EXIT.exec(line)) !== null) {
        return { code: Number(match[1]), logs };
      } else if ((match = ECHO.exec(line)) !== null) {
        logs.push(match[1] ?? "");
        status = 0;
      } else if ((match = PRINTF.exec(line)) !== null) {
        const target = place(match[2] ?? "");
        target.files.set(target.key, match[1] ?? "");
        status = 0;
      } else if ((match = TEST_CAT.exec(line)) !== null) {
        const target = place(match[1] ?? "");
        status = target.files.get(target.key) === match[2] ? 0 : 1;
      } else if ((match = TEST_VARIABLE.exec(line)) !== null) {
        status = service.environment.get(match[1] ?? "") === match[2] ? 0 : 1;
      } else if ((match = FIND_DELETE.exec(line)) !== null) {
        const target = place(match[1] ?? "");
        if (target.volume !== undefined && this.#runsOn(target.volume, server)) {
          // Emptied under a running database, the volume would be lost to it: the fake refuses, as a test should.
          logs.push("find: the data volume of a running database");
          status = 1;
        } else {
          target.files.clear();
          status = 0;
        }
      } else if ((match = TEST_EMPTY.exec(line)) !== null) {
        status = place(match[1] ?? "").files.size === 0 ? 0 : 1;
      } else if ((match = SERVED.exec(line)) !== null) {
        const [, host, name, text] = match;
        // Through the `dokploy-network` of the task's own server: a database on another server is not reached.
        const database = [...this.postgres.values()].find(
          (item) => (item.appName === host || item.name === host) && item.serverId === server,
        );
        const volume = database?.mounts.find((mount) => mount.type === "volume")?.volumeName ?? "";
        status =
          database?.applicationStatus === "done" &&
          this.volumes.get(volumeKey(server, volume))?.files.get(name ?? "") === text
            ? 0
            : 1;
      } else {
        status = 127;
      }
      if (errexit && status !== 0) {
        return { code: status, logs };
      }
    }
    return { code: status, logs };
  }
}

// The test Dokploy of the development of Pitrus: its access, read from the `.env` file of
// the repository's main checkout and never printed, and what the owner's key prepares and cleans up there. For the
// live tests and `pnpm --filter @pitrus/platform-dokploy live:prepare` only: never shipped, never run by the CI.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { reportedExitCode, Secret } from "@pitrus/core";

import { DokployClient, type Route } from "../src/client.js";
import { renderJob, WIPE_TASK, wipeDatabase, wipeJob } from "../src/compose-file.js";
import { dokployLockName, SHARED_LOCK_WAIT_MS, withFolderLock } from "../src/folder-lock.js";
import { record, records, text } from "../src/json.js";
import { postgresRef } from "../src/names.js";
import { logLines } from "../src/resources.js";

/** The project every step of the v1 works in, on the test Dokploy. */
export const TEST_PROJECT = "pitrus-v1";

/** The project of the prototype, which the member keeps. */
export const PROTOTYPE_PROJECT = "walback-prototype";

/**
 * The prefix of what a run creates on the test Dokploy (`PITRUS_LIVE_PREFIX`, `s08-` by default, the step that wrote
 * the adapter), its word (`s08`), and the start of the names of its Pitrus resources.
 */
export const STEP_PREFIX = stepPrefix(process.env.PITRUS_LIVE_PREFIX);
export const STEP_WORD = STEP_PREFIX.slice(0, -1);
export const PITRUS_PREFIX = `pitrus-contract-${STEP_WORD}`;

function stepPrefix(given: string | undefined): string {
  const prefix = given ?? "s08-";
  if (!/^s\d{2}-$/u.test(prefix)) throw new Error("PITRUS_LIVE_PREFIX is a step's prefix, such as s08-.");
  return prefix;
}

/**
 * Refuses a service bound for Dokploy's own server while `PITRUS_LIVE_SERVER` names another: every service the live
 * tests deploy follows that variable, as in `apps/live/src/server.ts`. Every creation of a service goes through here.
 */
export function requireLiveServer(
  serverId: string | undefined,
  what: string,
  name: string | undefined = process.env.PITRUS_LIVE_SERVER,
): void {
  const wanted = name?.trim();
  if (serverId === undefined && wanted !== undefined && wanted !== "") {
    throw new Error(
      `${what} would go on Dokploy's own server while PITRUS_LIVE_SERVER names another: every service the live tests ` +
        "deploy follows that variable.",
    );
  }
}

/**
 * The remote server the live tests put their databases on, by its name in Dokploy (`PITRUS_LIVE_SERVER`), resolved
 * with the owner's key, since `server.all` is refused to a member; `undefined` for the panel's own server, without
 * one. Fails if Dokploy has no active deploy server of that name, or two, and if the member does not see it in
 * `server.withSSHKey`, where the adapter looks for the containers a deletion left. As `apps/live/src/server.ts` does.
 */
export async function liveServer(
  owner: TestClient,
  member: TestClient,
  name: string | undefined = process.env.PITRUS_LIVE_SERVER,
): Promise<string | undefined> {
  const wanted = name?.trim();
  if (wanted === undefined || wanted === "") return undefined;
  const found = records(await owner.get("server.all", {})).filter(
    (server) => server.name === wanted && server.serverType !== "build",
  );
  if (found.length !== 1) {
    throw new Error(`PITRUS_LIVE_SERVER names ${String(found.length)} deploy servers of the test Dokploy, not one.`);
  }
  const [server] = found;
  if (server?.serverStatus !== undefined && server.serverStatus !== "active") {
    throw new Error("The server PITRUS_LIVE_SERVER names is not active in Dokploy.");
  }
  const serverId = text(server ?? {}, "serverId");
  const seen = records(await member.get("server.withSSHKey", {})).some((item) => item.serverId === serverId);
  if (!seen) throw new Error("The member does not see the server PITRUS_LIVE_SERVER names (server.withSSHKey).");
  return serverId;
}

/** The access to the test Dokploy. */
export interface TestAccess {
  readonly url: string;
  readonly owner: Secret;
  readonly member: Secret;
}

/** Reads the access from the `.env` file of the main checkout, the first path `git worktree list` gives. */
export function readTestAccess(): TestAccess {
  const listing = execFileSync("git", ["worktree", "list", "--porcelain"], { encoding: "utf8" });
  const main = /^worktree (.+)$/mu.exec(listing)?.[1];
  if (main === undefined) {
    throw new Error("The main checkout of the repository cannot be found.");
  }
  const values = new Map<string, string>();
  for (const line of readFileSync(join(main, ".env"), "utf8").split("\n")) {
    const match = /^([A-Z_][A-Z0-9_]*)=(.*)$/u.exec(line.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) {
      values.set(match[1], match[2].replace(/^(['"])(.*)\1$/u, "$2"));
    }
  }
  const read = (name: string): string => {
    const value = values.get(name);
    if (value === undefined || value.length === 0) {
      throw new Error(`${name} is missing from the .env file of the main checkout.`);
    }
    return value;
  };
  return {
    url: read("DOKPLOY_URL"),
    owner: Secret.of(read("DOKPLOY_API_KEY")),
    member: Secret.of(read("DOKPLOY_MEMBER_API_KEY")),
  };
}

/** A client of every route, for the tests, which stand for the user too. */
export type TestClient = DokployClient<Route>;

export function ownerClient(access: TestAccess): TestClient {
  return new DokployClient<Route>({ url: access.url, apiKey: access.owner });
}

export function memberClient(access: TestAccess): TestClient {
  return new DokployClient<Route>({ url: access.url, apiKey: access.member });
}

/** The test project's environment, and the member's user, once prepared. */
export interface PreparedProject {
  readonly environmentId: string;
  readonly memberUserId: string;
}

const KINDS = ["postgres", "compose", "applications", "mysql", "mariadb", "mongo", "redis", "libsql"] as const;

/** The names of every service of every project the owner sees, one line per environment. */
export async function inventory(owner: TestClient): Promise<string[]> {
  const lines: string[] = [];
  for (const project of records(await owner.get("project.all", {}))) {
    for (const environment of records(project.environments)) {
      const names = KINDS.flatMap((kind) => records(environment[kind]).map((service) => text(service, "name"))).sort();
      lines.push(`${text(project, "name")}/${text(environment, "name")}: ${names.join(", ")}`);
    }
  }
  return lines.sort();
}

async function projectEnvironment(
  owner: TestClient,
  name: string,
): Promise<{ projectId: string; environmentId: string } | undefined> {
  const project = records(await owner.get("project.all", {})).find((item) => item.name === name);
  if (project === undefined) return undefined;
  const environment = records(project.environments)[0];
  return environment === undefined
    ? undefined
    : { projectId: text(project, "projectId"), environmentId: text(environment, "environmentId") };
}

/** The member's permissions, as `user.assignPermissions` takes them. */
interface Permissions {
  readonly id: string;
  readonly accessedProjects: string[];
  readonly accessedEnvironments: string[];
  readonly accessedServices: string[];
  readonly accessedGitProviders: string[];
  readonly accessedServers: string[];
  readonly canCreateProjects: boolean;
  readonly canCreateServices: boolean;
  readonly canDeleteProjects: boolean;
  readonly canDeleteServices: boolean;
  readonly canAccessToDocker: boolean;
  readonly canAccessToTraefikFiles: boolean;
  readonly canAccessToAPI: boolean;
  readonly canAccessToSSHKeys: boolean;
  readonly canAccessToGitProviders: boolean;
  readonly canDeleteEnvironments: boolean;
  readonly canCreateEnvironments: boolean;
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** The member's permissions, read with its own key. */
export async function memberPermissions(member: TestClient): Promise<Permissions> {
  const user = record(await member.get("user.get", {}), "member");
  const flag = (name: string): boolean => user[name] === true;
  return {
    id: text(user, "userId"),
    accessedProjects: strings(user.accessedProjects),
    accessedEnvironments: strings(user.accessedEnvironments),
    accessedServices: strings(user.accessedServices),
    accessedGitProviders: strings(user.accessedGitProviders),
    accessedServers: strings(user.accessedServers),
    canCreateProjects: flag("canCreateProjects"),
    canCreateServices: flag("canCreateServices"),
    canDeleteProjects: flag("canDeleteProjects"),
    canDeleteServices: flag("canDeleteServices"),
    canAccessToDocker: flag("canAccessToDocker"),
    canAccessToTraefikFiles: flag("canAccessToTraefikFiles"),
    canAccessToAPI: flag("canAccessToAPI"),
    canAccessToSSHKeys: flag("canAccessToSSHKeys"),
    canAccessToGitProviders: flag("canAccessToGitProviders"),
    canDeleteEnvironments: flag("canDeleteEnvironments"),
    canCreateEnvironments: flag("canCreateEnvironments"),
  };
}

const union = (a: readonly string[], b: readonly string[]): string[] => [...new Set([...a, ...b])];

/**
 * The folder of the tools' locks, in the git folder common to every checkout of the repository: the one apps/live
 * takes for its creations, deletions and changes of the member's rights (`apps/live/src/run-lock.ts`), so that the
 * live tests and the trials of apps/live go one at a time across the processes of the machine.
 */
export function liveLockFolder(): string {
  const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    encoding: "utf8",
  }).trim();
  return join(common, "pitrus-live", "locks");
}

/** Runs a change of the member's rights while no other trial of the machine changes them, or creates a service. */
export type RightsLock = <T>(run: () => Promise<T>) => Promise<T>;

/** The lock of a Dokploy's rights and creations, shared with apps/live (`oneAtATime`), in `folder`. */
export function rightsLock(dokploy: string, folder: string = liveLockFolder()): RightsLock {
  return (run) => withFolderLock(folder, dokployLockName(dokploy), run, { timeoutMs: SHARED_LOCK_WAIT_MS });
}

/**
 * Gives the member more projects, environments and services. `user.assignPermissions` replaces the whole lists: read
 * and written under the lock, the current ones are kept, the prototype's project and another trial's grants among them.
 */
export async function grantMember(
  owner: TestClient,
  member: TestClient,
  more: {
    readonly projects?: readonly string[];
    readonly environments?: readonly string[];
    readonly services?: readonly string[];
  },
  lock: RightsLock,
): Promise<void> {
  await lock(async () => {
    const current = await memberPermissions(member);
    await owner.post("user.assignPermissions", {
      ...current,
      accessedProjects: union(current.accessedProjects, more.projects ?? []),
      accessedEnvironments: union(current.accessedEnvironments, more.environments ?? []),
      accessedServices: union(current.accessedServices, more.services ?? []),
    });
  });
}

/** The identifier of a service of each kind, by the key of its list in an environment. */
const SERVICE_IDS: Readonly<Record<string, string>> = {
  applications: "applicationId",
  compose: "composeId",
  postgres: "postgresId",
  mysql: "mysqlId",
  mariadb: "mariadbId",
  mongo: "mongoId",
  redis: "redisId",
  libsql: "libsqlId",
};

/**
 * Takes back from the member, once the run deleted what it created, the services it was given during the run that no
 * longer exist: those of this run. The services it had before the run stay, and so does every one that still exists,
 * another trial's grant made meanwhile among them. The lists are read again under the lock, never written back from
 * the start of the run. The live tests take no right away from the member, so there is none to give back.
 */
export async function settleMemberServices(
  owner: TestClient,
  member: TestClient,
  before: readonly string[],
  lock: RightsLock,
): Promise<void> {
  await lock(async () => {
    const current = await memberPermissions(member);
    const existing = new Set<string>();
    for (const project of records(await owner.get("project.all", {}))) {
      for (const environment of records(project.environments)) {
        for (const [kind, key] of Object.entries(SERVICE_IDS)) {
          for (const service of records(environment[kind])) existing.add(text(service, key));
        }
      }
    }
    const kept = new Set(before);
    const services = current.accessedServices.filter((service) => kept.has(service) || existing.has(service));
    if (services.length === current.accessedServices.length) return;
    await owner.post("user.assignPermissions", { ...current, accessedServices: services });
  });
}

/**
 * Creates the test project if it is missing, with the owner's key, and opens it to the member next to the
 * prototype's project. Changes nothing when both are done.
 */
export async function prepareTestProject(access: TestAccess): Promise<PreparedProject> {
  const owner = ownerClient(access);
  const member = memberClient(access);
  let place = await projectEnvironment(owner, TEST_PROJECT);
  if (place === undefined) {
    await owner.post("project.create", {
      name: TEST_PROJECT,
      description: "Pitrus v1 tests: steps create and delete services here",
    });
    place = await projectEnvironment(owner, TEST_PROJECT);
  }
  if (place === undefined) {
    throw new Error(`The project ${TEST_PROJECT} could not be created.`);
  }
  const permissions = await memberPermissions(member);
  if (
    !permissions.accessedProjects.includes(place.projectId) ||
    !permissions.accessedEnvironments.includes(place.environmentId)
  ) {
    await grantMember(
      owner,
      member,
      { projects: [place.projectId], environments: [place.environmentId] },
      rightsLock(access.url),
    );
  }
  return { environmentId: place.environmentId, memberUserId: permissions.id };
}

/** Whether a service's name is one this step creates. */
export function isStepName(name: string): boolean {
  return name.startsWith(STEP_PREFIX) || name.startsWith(PITRUS_PREFIX);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** What a compose service run once left: whether it deployed, and the logs of one of its services. */
export interface RunOnce {
  readonly deployed: boolean;
  readonly logs: readonly string[];
}

/**
 * Creates a compose service, deploys it, waits until the container of one of its services has exited, reads its logs,
 * and deletes the service, with its volumes if asked, even after a failure.
 */
export async function runOnce(
  client: TestClient,
  service: {
    readonly environmentId: string;
    /** The remote server it runs on, the panel's own without one. */
    readonly serverId?: string;
    readonly name: string;
    readonly composeFile: string;
    readonly env?: string;
    readonly container: string;
    readonly deleteVolumes: boolean;
  },
): Promise<RunOnce> {
  requireLiveServer(service.serverId, `The service ${service.name}`);
  const created = record(
    await client.post("compose.create", {
      name: service.name,
      environmentId: service.environmentId,
      ...(service.serverId === undefined ? {} : { serverId: service.serverId }),
      composeType: "docker-compose",
      description: "Pitrus S08 live tests, deleted by them",
    }),
    "compose service",
  );
  const composeId = text(created, "composeId");
  const appName = text(created, "appName");
  try {
    await client.post("compose.update", {
      composeId,
      sourceType: "raw",
      composeType: "docker-compose",
      composeFile: service.composeFile,
      env: service.env ?? "",
    });
    await client.post("compose.deploy", { composeId });
    let status = "running";
    for (let waited = 0; waited < 600_000 && status === "running"; waited += 3_000) {
      await sleep(3_000);
      status =
        (records(await client.get("deployment.allByCompose", { composeId }))[0]?.status as string | undefined) ??
        "running";
    }
    if (status !== "done") return { deployed: false, logs: [] };
    for (let waited = 0; waited < 600_000; waited += 3_000) {
      const containers = records(
        await client.get("docker.getContainersByAppNameMatch", {
          appName,
          appType: "docker-compose",
          ...(service.serverId === undefined ? {} : { serverId: service.serverId }),
        }),
      );
      const container = containers.find((item) => text(item, "name") === `${appName}-${service.container}-1`);
      if (container !== undefined && text(container, "state") === "exited") {
        const logs = await client.get("compose.readLogs", {
          composeId,
          containerId: text(container, "containerId"),
          tail: 200,
        });
        return { deployed: true, logs: logLines(logs) };
      }
      await sleep(3_000);
    }
    throw new Error(`The container ${service.container} did not exit.`);
  } finally {
    await client.post("compose.delete", { composeId, deleteVolumes: service.deleteVolumes }, 600_000);
  }
}

/**
 * Stops a database, empties its data volume by the adapter's wipe job, then deletes it, with the owner's key: what
 * Pitrus does for the databases it created, for the fixtures, which stand for the user's. A data volume that existed
 * stays on the server, empty; one that did not is created by the wipe job and deleted with it.
 */
export async function wipeAndRemove(owner: TestClient, postgresId: string): Promise<void> {
  const database = record(await owner.get("postgres.one", { postgresId }), "database");
  const name = text(database, "name");
  const image = text(database, "dockerImage");
  const volume = records(database.mounts).find((mount) => mount.type === "volume");
  if (database.applicationStatus !== "idle") {
    await owner.post("postgres.stop", { postgresId }, 600_000);
  }
  if (volume !== undefined) {
    const job = wipeJob(name, postgresRef(postgresId), image);
    // On the database's server: on another, the wipe job would empty a new volume of the same name.
    const serverId = typeof database.serverId === "string" ? database.serverId : undefined;
    const run = await runOnce(owner, {
      environmentId: text(database, "environmentId"),
      ...(serverId === undefined ? {} : { serverId }),
      name: job.name,
      composeFile: renderJob(job, wipeDatabase(image, text(volume, "volumeName"))).composeFile,
      container: WIPE_TASK,
      deleteVolumes: true,
    });
    if (!run.deployed || reportedExitCode(WIPE_TASK, run.logs) !== 0) {
      throw new Error(`The data volume of ${name} could not be emptied; the database is kept.`);
    }
  }
  await owner.post("postgres.remove", { postgresId }, 600_000);
}

/**
 * Deletes, with the owner's key, every service of the test project that this step created and that is left, even
 * after a failure: compose services with their volumes first, then databases, their data volumes emptied first.
 * Returns their names.
 */
export async function sweep(owner: TestClient, environmentId: string): Promise<string[]> {
  const environment = record(await owner.get("environment.one", { environmentId }), "environment");
  const deleted: string[] = [];
  for (const compose of records(environment.compose).filter((item) => isStepName(text(item, "name")))) {
    await owner.post("compose.delete", { composeId: text(compose, "composeId"), deleteVolumes: true }, 600_000);
    deleted.push(text(compose, "name"));
  }
  for (const postgres of records(environment.postgres).filter((item) => isStepName(text(item, "name")))) {
    await wipeAndRemove(owner, text(postgres, "postgresId"));
    deleted.push(text(postgres, "name"));
  }
  return deleted;
}

// The databases of the tests: created with the owner's key, which stands for the person and their own databases,
// then given to the member, as the person gives Pitrus a database in Dokploy (architecture, section 3.2). Deleted
// with the owner's key too, their data volume emptied first: Dokploy's API never removes a database's volume.

import { randomBytes } from "node:crypto";

import { type LiveClient, TEST_PROJECT } from "./access.js";
import { onServer, runOnce } from "./compose.js";
import { record, records, text } from "./dokploy.js";
import { parsePermissions, type Permissions } from "./permissions.js";
import { oneAtATime } from "./run-lock.js";
import { requireLiveServer } from "./server.js";

/** The image of a version of PostgreSQL, as Dokploy offers it: the tag alone, from which it derives the data path. */
export const postgresImage = (version: number): string => `postgres:${String(version)}`;

/** A password of letters and digits, which Dokploy takes for a database's main password. */
export function databasePassword(): string {
  return randomBytes(24)
    .toString("base64url")
    .replace(/[^A-Za-z0-9]/gu, "")
    .slice(0, 24);
}

/**
 * Creates a database with the owner's key, deploys it, and gives it to the member, whose other access is kept. `args`
 * are the arguments of its start-up, as a person sets them in Dokploy before the first deployment.
 */
export async function createDatabase(
  owner: LiveClient,
  member: LiveClient,
  place: {
    readonly environmentId: string;
    /** The remote server it goes on, the panel's own without one. */
    readonly serverId?: string;
    readonly name: string;
    readonly version: number;
    readonly args?: readonly string[];
  },
): Promise<string> {
  requireLiveServer(place.serverId, `The database ${place.name}`);
  // Under the lock of the creations too: Dokploy may rewrite a list of services at any creation (src/run-lock.ts).
  const created = record(
    await oneAtATime(() =>
      owner.post("postgres.create", {
        name: place.name,
        appName: place.name,
        databaseName: "app",
        databaseUser: "app",
        databasePassword: databasePassword(),
        dockerImage: postgresImage(place.version),
        environmentId: place.environmentId,
        ...onServer(place.serverId),
        description: "Pitrus tests: a database of the person's, deleted after",
      }),
    ),
    "database",
  );
  const postgresId = text(created, "postgresId");
  if (place.args !== undefined) await owner.post("postgres.update", { postgresId, args: [...place.args] });
  await grantServices(owner, member, [postgresId]);
  await owner.post("postgres.deploy", { postgresId }, 900_000);
  return postgresId;
}

/** The member's permissions, read with its own key, checked before anything is written back (`parsePermissions`). */
export async function memberPermissions(member: LiveClient): Promise<Permissions> {
  const project = records(await member.get("project.all", {})).find((item) => item.name === TEST_PROJECT);
  if (project === undefined) throw new Error(`The member does not see the project ${TEST_PROJECT}: prepare it first.`);
  return parsePermissions(record(await member.get("user.get", {}), "member"), text(project, "projectId"));
}

/**
 * Gives the member more services. `user.assignPermissions` replaces every list: the current ones are kept, the
 * prototype's project among them.
 */
export async function grantServices(owner: LiveClient, member: LiveClient, services: readonly string[]): Promise<void> {
  await oneAtATime(async () => {
    const current = await memberPermissions(member);
    await owner.post("user.assignPermissions", {
      ...current,
      accessedServices: [...new Set([...current.accessedServices, ...services])],
    });
  });
}

/** The services given to the member. */
export async function memberServices(member: LiveClient): Promise<string[]> {
  return (await memberPermissions(member)).accessedServices;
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
 * Takes back from the member the services that no longer exist, keeping those it had before the run and every one
 * that still exists: another step's, created meanwhile, stays. Its other access is kept.
 */
export async function settleMemberServices(
  owner: LiveClient,
  member: LiveClient,
  before: readonly string[],
): Promise<void> {
  await oneAtATime(async () => {
    // Under the lock, the list first, then the services: every one in the list was created before, by any trial.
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

/** The projects the member sees, by name, sorted. */
export async function memberProjects(member: LiveClient): Promise<string[]> {
  return records(await member.get("project.all", {}))
    .map((project) => text(project, "name"))
    .sort();
}

/** Takes services back from the member, its other access kept. */
export async function revokeServices(
  owner: LiveClient,
  member: LiveClient,
  services: readonly string[],
): Promise<void> {
  await oneAtATime(async () => {
    const current = await memberPermissions(member);
    const gone = new Set(services);
    await owner.post("user.assignPermissions", {
      ...current,
      accessedServices: current.accessedServices.filter((service) => !gone.has(service)),
    });
  });
}

/**
 * The compose file of the job that empties a database's data volume. It declares the volume as its own, as the wipe
 * job of the adapter does: compose creates the volume of a database that never started, which deleting the job with
 * its volumes removes; a volume that exists stays, emptied.
 */
export function wipeComposeFile(image: string, volume: string): string {
  return [
    "services:",
    "  wipe:",
    `    image: ${JSON.stringify(image)}`,
    '    restart: "no"',
    "    user: root",
    '    entrypoint: ["sh", "-c", "find /data -mindepth 1 -delete && echo pitrus-wiped $(ls -A /data | wc -l)"]',
    '    volumes: ["data:/data"]',
    "volumes:",
    "  data:",
    `    name: ${JSON.stringify(volume)}`,
    "",
  ].join("\n");
}

/**
 * Stops a database, empties its data volume by a job on its own image, then deletes it, with the owner's key. The
 * volume stays on the server, empty; a database that never started has none left. A database whose volume could not
 * be emptied is kept.
 */
export async function wipeAndRemove(owner: LiveClient, postgresId: string, jobName: string): Promise<void> {
  const database = record(await owner.get("postgres.one", { postgresId }), "database");
  const volume = records(database.mounts).find((mount) => mount.type === "volume");
  if (database.applicationStatus !== "idle") {
    await owner.post("postgres.stop", { postgresId }, 900_000);
  }
  if (volume !== undefined) {
    // On the database's server: on another, the job would empty a new volume of the same name.
    const logs = await runOnce(owner, {
      environmentId: text(database, "environmentId"),
      ...onServer(typeof database.serverId === "string" ? database.serverId : undefined),
      name: jobName,
      description: "Pitrus tests: empties the data volume of a test database, deleted after",
      composeFile: wipeComposeFile(text(database, "dockerImage"), text(volume, "volumeName")),
      container: "wipe",
      timeoutMs: 900_000,
    });
    if (!logs.includes("pitrus-wiped 0")) {
      throw new Error(`The data volume of ${text(database, "name")} could not be emptied; the database is kept.`);
    }
  }
  await oneAtATime(() => owner.post("postgres.remove", { postgresId }, 900_000));
}

// The person of manual mode, for the trials on the test Dokploy: applies each step the interface shows, as a person
// would in Dokploy's panel, through Dokploy's API with the owner's key, from what the step shows only (its message, its
// values and its files, the secrets among them revealed by the interface). Then says what the step gave: for a job, the
// exit of its check task and the logs of a summary task; for a database it creates, what the platform gives it. It
// knows the steps of installing an agent, protecting a database and deactivating it, restoring it and discarding the
// restored database, checking and running a copy back and repointing to the restored database (stopping the original
// among them), and changing the service of an agent already there; and the facts of a database a step asks for, read on
// the platform.
import { PANEL_SERVER } from "@pitrus/platform-dokploy";

import type { LiveClient } from "./access.js";
import {
  type ComposeService,
  composeService,
  containerLogs,
  containers,
  deleteCompose,
  onServer,
  redeployCompose,
} from "./compose.js";
import { type Json, record, records, servicesOf, text, waitFor } from "./dokploy.js";
import { oneAtATime } from "./run-lock.js";
import { pickServer, requireLiveServer } from "./server.js";

/**
 * The tasks whose logs the person pastes: the summary of a restored database (SUMMARY_TASK of the core), and what the
 * check of a copy back found (COPY_BACK_CHECK_TASK).
 */
const LOGGED_TASKS = ["summary", "copy-back-check"];

/** How long Dokploy's `appName` of a service is at most, as the adapter cuts it (APP_NAME_LENGTH). */
const APP_NAME_LENGTH = 56;

/** A step as the interface shows it, its secrets revealed. */
export interface ShownStep {
  readonly message: string;
  readonly values: Readonly<Record<string, string>>;
  readonly files: readonly { readonly name: string; readonly content: string }[];
  /** The task whose exit answers, for a job that checks something. */
  readonly check?: { readonly task: string; readonly notes: readonly unknown[] };
  /** What the person enters once the step is applied: what the platform gave the database it created. */
  readonly asks?: readonly string[];
}

/** What the person reports of a step. */
export interface StepReport {
  /** Whether the check task exited with 0. */
  readonly answer?: boolean;
  /** Whether a task of the job failed. */
  readonly failed?: boolean;
  /** The note tasks of the check that exited with 1. */
  readonly notes?: readonly string[];
  /** What the step asks for, as the platform gave it. */
  readonly outcome?: Readonly<Record<string, string>>;
  /** The logs of a summary task, pasted as they are. */
  readonly summary?: string;
}

/** Where the person works: the test project's environment, where the databases, the agents and the jobs are. */
export interface Workplace {
  readonly owner: LiveClient;
  readonly environmentId: string;
}

/** The value a step shows, which it must show. */
function value(step: ShownStep, name: string): string {
  const found = step.values[name];
  if (found === undefined) throw new Error(`The step ${step.message} shows no ${name}.`);
  return found;
}

/** The file a step shows, which it must show; `undefined` when it may be left out (an empty environment). */
function file(step: ShownStep, name: string, optional = false): string | undefined {
  const found = step.files.find((item) => item.name === name)?.content;
  if (found === undefined && !optional) throw new Error(`The step ${step.message} shows no file ${name}.`);
  return found;
}

/**
 * The compose service of a name in the test environment, if there is one. Its `appName` and server are read from the
 * service itself: the environment's list of Dokploy v0.31.12 gives a compose service without its `appName`.
 */
async function composeNamed(place: Workplace, name: string): Promise<ComposeService | undefined> {
  const found = (await servicesOf(place.owner, place.environmentId, "compose")).find(
    (service) => text(service, "name") === name,
  );
  return found === undefined ? undefined : composeService(place.owner, text(found, "composeId"));
}

/** A database the step names, by its handle: `ref:postgres:<id>` or `name:<name>`. */
async function databaseOf(place: Workplace, handle: string): Promise<Json> {
  let postgresId: string | undefined;
  if (handle.startsWith("ref:postgres:")) {
    postgresId = handle.slice("ref:postgres:".length);
  } else if (handle.startsWith("name:")) {
    const name = handle.slice("name:".length);
    const found = (await servicesOf(place.owner, place.environmentId, "postgres")).find(
      (service) => text(service, "name") === name,
    );
    postgresId = found === undefined ? undefined : text(found, "postgresId");
  }
  if (postgresId === undefined) throw new Error(`No database is named by ${handle}.`);
  return record(await place.owner.get("postgres.one", { postgresId }), "database");
}

/**
 * The `serverId` of the server a step names, by the name Dokploy shows it under, read with the owner's key: the person
 * picks it by that name in Dokploy's dialog. `undefined` when the step names none: Dokploy's own server.
 */
async function serverNamed(place: Workplace, step: ShownStep): Promise<string | undefined> {
  const name = step.values.server ?? "";
  if (name === "") return undefined;
  return pickServer(records(await place.owner.get("server.all", {})), name);
}

/** The `appName` a person gives a service of a name, as the adapter does. */
function appNameOf(name: string): string {
  return name
    .slice(0, APP_NAME_LENGTH)
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/-+$/u, "");
}

/** Creates a compose service as the step shows it, or takes the one of its name, then writes and deploys it. */
async function deploy(
  place: Workplace,
  step: ShownStep,
  environmentId: string,
  name = value(step, "name"),
  composeFile = "compose.yml",
): Promise<ComposeService> {
  let service = await composeNamed(place, name);
  if (service === undefined) {
    const server = await serverNamed(place, step);
    requireLiveServer(server, `The service ${name}`);
    // One at a time with the creations of the trials beside it, as every creation of the tools (src/run-lock.ts).
    const created = record(
      await oneAtATime(() =>
        place.owner.post("compose.create", {
          name,
          appName: step.values.name === name ? value(step, "appName") : appNameOf(name),
          environmentId,
          composeType: "docker-compose",
          description: value(step, "description"),
          ...(server === undefined ? {} : { serverId: server }),
        }),
      ),
      "compose service",
    );
    service = {
      composeId: text(created, "composeId"),
      appName: text(created, "appName"),
      ...onServer(server),
    };
  }
  const environment = composeFile === "compose.yml" ? (file(step, "environment", true) ?? "") : "";
  await redeployCompose(place.owner, service, file(step, composeFile) ?? "", environment);
  return service;
}

/** Deletes a compose service of a name, if there is one, keeping its volumes, and waits until its containers are gone. */
async function deleteKeepingVolumes(place: Workplace, name: string): Promise<void> {
  const service = await composeNamed(place, name);
  if (service === undefined) return;
  await oneAtATime(() =>
    place.owner.post("compose.delete", { composeId: service.composeId, deleteVolumes: false }, 600_000),
  );
  await waitFor(
    `the containers of ${service.appName} to be gone`,
    async () => ((await containers(place.owner, service)).size === 0 ? true : undefined),
    { timeoutMs: 300_000, everyMs: 5_000 },
  );
}

/** The exit code of a container that exited, from its status (`Exited (0) 3 seconds ago`). */
function exitCode(container: Json): number | undefined {
  const status = typeof container.status === "string" ? container.status : "";
  const match = /Exited \((\d+)\)/u.exec(status);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/** The services of a compose file: the keys indented once under `services:`. */
export function composeTasks(composeFile: string): string[] {
  const tasks: string[] = [];
  let inServices = false;
  for (const line of composeFile.split("\n")) {
    if (/^\S/u.test(line)) inServices = /^services:\s*$/u.test(line);
    const match = inServices ? /^ {2}([A-Za-z0-9_.-]+):\s*$/u.exec(line) : null;
    if (match?.[1] !== undefined) tasks.push(match[1]);
  }
  return tasks;
}

/** Waits until every task of a job has exited, then reads what they gave. */
async function jobOutcome(place: Workplace, service: ComposeService, step: ShownStep): Promise<StepReport> {
  const tasks = composeTasks(file(step, "compose.yml") ?? "");
  const exited = await waitFor(
    `the tasks of ${value(step, "name")} to exit`,
    async () => {
      const found = await containers(place.owner, service);
      const codes = new Map<string, number>();
      for (const [task, container] of found) {
        const code = exitCode(container);
        if (container.state !== "exited" || code === undefined) return undefined;
        codes.set(task, code);
      }
      return tasks.every((task) => codes.has(task)) ? codes : undefined;
    },
    { timeoutMs: 900_000, everyMs: 5_000 },
  );
  // A task that raises a note exits with 1 and stops nothing; another failure of a task does.
  const noteTasks = new Set(
    (step.check?.notes ?? []).map((note) =>
      typeof note === "string" ? note : typeof note === "object" && note !== null ? text(note as Json, "task") : "",
    ),
  );
  const failed = [...exited].some(
    ([task, code]) => task !== step.check?.task && code !== 0 && !(code === 1 && noteTasks.has(task)),
  );
  if (failed) return { failed: true };
  // The logs of a summary or of a check of a copy back, which the person copies from the platform's screen of the job.
  const found = await containers(place.owner, service);
  for (const task of LOGGED_TASKS) {
    const container = found.get(task);
    if (container === undefined) continue;
    const lines = await containerLogs(place.owner, service, container);
    return { summary: `${lines.join("\n")}\n` };
  }
  if (step.check === undefined) return {};
  const code = exited.get(step.check.task);
  if (code === undefined || code > 1) return { failed: true };
  const notes = [...exited].filter(([task, exit]) => noteTasks.has(task) && exit === 1).map(([task]) => task);
  return { answer: code === 0, ...(notes.length === 0 ? {} : { notes }) };
}

/** Where a run of items starts in a list, or -1. */
function runIndex(list: readonly string[], items: readonly string[]): number {
  if (items.length === 0) return -1;
  for (let at = 0; at + items.length <= list.length; at += 1) {
    if (items.every((item, offset) => list[at + offset] === item)) return at;
  }
  return -1;
}

/** Mounts or removes the step's files on the database, and adds or removes its start-up arguments, without a restart. */
async function configure(place: Workplace, step: ShownStep): Promise<void> {
  const database = await databaseOf(place, value(step, "database"));
  const postgresId = text(database, "postgresId");
  const present = value(step, "presence") === "present";
  const mounts = records(database.mounts).filter((mount) => mount.type === "file");
  for (const shown of step.files) {
    const atPath = mounts.filter((mount) => mount.mountPath === shown.name);
    if (!present) {
      for (const mount of atPath) await place.owner.post("mounts.remove", { mountId: text(mount, "mountId") });
    } else if (!atPath.some((mount) => mount.content === shown.content)) {
      const [first] = atPath;
      if (first === undefined) {
        await place.owner.post("mounts.create", {
          type: "file",
          content: shown.content,
          mountPath: shown.name,
          filePath: `by-hand-${shown.name.replace(/[^A-Za-z0-9._-]+/gu, "-")}`,
          serviceId: postgresId,
          serviceType: "postgres",
        });
      } else {
        await place.owner.post("mounts.update", { mountId: text(first, "mountId"), content: shown.content });
      }
    }
  }
  const items = value(step, "arguments")
    .split(" ")
    .filter((item) => item !== "");
  const args = Array.isArray(database.args) ? database.args.map(String) : [];
  const at = runIndex(args, items);
  if (present && at < 0) args.push(...items);
  if (!present && at >= 0) args.splice(at, items.length);
  await place.owner.post("postgres.update", { postgresId, args });
}

/** The data volume of a database, where its container mounts its data. */
function dataVolumeOf(database: Json): string | undefined {
  const volume = records(database.mounts).find((mount) => mount.type === "volume");
  return volume === undefined ? undefined : text(volume, "volumeName");
}

/** The facts of a database as the person reads them on the platform, by the names of the interface. */
export function factsOf(database: Json): Record<string, string> {
  const serverId = typeof database.serverId === "string" && database.serverId !== "" ? database.serverId : undefined;
  const volume = dataVolumeOf(database);
  return {
    ref: `postgres:${text(database, "postgresId")}`,
    database: `postgres:${text(database, "postgresId")}`,
    image: text(database, "dockerImage"),
    host: text(database, "appName"),
    // The panel's own server has no identifier: the adapter's reference for it, as for every other server.
    server: serverId ?? PANEL_SERVER,
    ...(volume === undefined ? {} : { dataVolumes: volume }),
  };
}

/** The facts a step asks for of a database the person finds by its name on the platform. */
export async function tellByHand(
  place: Workplace,
  name: string,
  facts: readonly string[],
): Promise<Record<string, string>> {
  const database = await databaseOf(place, `name:${name}`);
  const known = factsOf(database);
  const told: Record<string, string> = {};
  for (const fact of facts) {
    const found = known[fact];
    if (found === undefined) throw new Error(`The trial cannot read the fact ${fact} of ${name} on the platform.`);
    told[fact] = found;
  }
  return told;
}

/**
 * Creates a database like the original, as the person would in the panel: its server, environment, main user, database
 * name, main password and other settings and its mounted files, under the step's name and description, with the
 * start-up the step gives in place of the original's, not started. Then reads what the platform gave it.
 */
async function createLike(place: Workplace, step: ShownStep): Promise<StepReport> {
  const original = await databaseOf(place, `ref:${value(step, "like")}`);
  const name = value(step, "name");
  const environmentId = text(original, "environmentId");
  const named = async (): Promise<Json | undefined> =>
    (await servicesOf(place.owner, environmentId, "postgres")).find((service) => text(service, "name") === name);
  if ((await named()) === undefined) {
    const serverId = typeof original.serverId === "string" && original.serverId !== "" ? original.serverId : undefined;
    requireLiveServer(serverId, `The database ${name}`);
    await place.owner.post("postgres.create", {
      name,
      appName: value(step, "appName"),
      description: value(step, "description"),
      databaseName: text(original, "databaseName"),
      databaseUser: text(original, "databaseUser"),
      databasePassword: text(original, "databasePassword"),
      dockerImage: step.values.dockerImage ?? text(original, "dockerImage"),
      environmentId,
      ...(serverId === undefined ? {} : { serverId }),
    });
  }
  const found = await named();
  if (found === undefined) throw new Error(`The database ${name} created by hand cannot be found.`);
  const postgresId = text(found, "postgresId");
  // Its settings: the original's resources, its start-up those the step shows.
  const copied: Record<string, unknown> = {};
  for (const setting of ["memoryReservation", "memoryLimit", "cpuReservation", "cpuLimit", "shmSize"]) {
    if (original[setting] !== undefined && original[setting] !== null) copied[setting] = original[setting];
  }
  await place.owner.post("postgres.update", {
    postgresId,
    ...copied,
    // A command only when the step shows one, as the original's; its environment the step's, empty without a file.
    ...(step.values.command === undefined ? {} : { command: step.values.command }),
    // One argument per line, as the instruction shows them.
    args: (step.values.arguments ?? "").split("\n").filter((item) => item !== ""),
    env: file(step, "environment", true) ?? "",
  });
  const created = record(await place.owner.get("postgres.one", { postgresId }), "database");
  for (const mount of records(original.mounts).filter((item) => item.type === "file")) {
    const present = records(created.mounts).some(
      (item) => item.type === "file" && item.mountPath === mount.mountPath && item.content === mount.content,
    );
    if (present) continue;
    await place.owner.post("mounts.create", {
      type: "file",
      content: typeof mount.content === "string" ? mount.content : "",
      mountPath: text(mount, "mountPath"),
      filePath: text(mount, "filePath"),
      serviceId: postgresId,
      serviceType: "postgres",
    });
  }
  const given = factsOf(record(await place.owner.get("postgres.one", { postgresId }), "database"));
  const outcome: Record<string, string> = {};
  for (const ask of step.asks ?? []) {
    const found = given[ask];
    if (found === undefined) throw new Error(`The platform gives ${name} no ${ask}.`);
    outcome[ask] = found;
  }
  return { outcome };
}

/** Deploys a database and waits until it runs. */
async function deployDatabase(place: Workplace, postgresId: string): Promise<void> {
  await place.owner.post("postgres.deploy", { postgresId }, 900_000);
  await waitFor(
    "the database to run",
    async () => {
      const database = record(await place.owner.get("postgres.one", { postgresId }), "database");
      return database.applicationStatus === "done" ? true : undefined;
    },
    { timeoutMs: 600_000 },
  );
}

/**
 * Deletes a database as the step shows: stops it, empties its data volume by the wipe job, deletes the job with its
 * volumes, then the database. A database already gone is left as it is.
 */
async function deleteByHand(place: Workplace, step: ShownStep): Promise<StepReport> {
  const name = value(step, "database").slice("name:".length);
  const found = (await servicesOf(place.owner, place.environmentId, "postgres")).find(
    (service) => text(service, "name") === name,
  );
  if (found !== undefined) {
    const database = await databaseOf(place, value(step, "database"));
    const postgresId = text(database, "postgresId");
    if (database.applicationStatus !== "idle") await place.owner.post("postgres.stop", { postgresId }, 900_000);
    const job = await deploy(place, step, text(database, "environmentId"));
    const report = await jobOutcome(place, job, step);
    if (report.failed === true) return report;
    await deleteCompose(place.owner, job);
    await place.owner.post("postgres.remove", { postgresId }, 900_000);
  } else {
    const job = await composeNamed(place, value(step, "name"));
    if (job !== undefined) await deleteCompose(place.owner, job);
  }
  return {};
}

/** Applies a step as the person would, and says what it gave. */
export async function applyByHand(place: Workplace, step: ShownStep): Promise<StepReport> {
  switch (step.message) {
    case "dokploy.deploy-agent":
      await deploy(place, step, value(step, "environment"));
      return {};
    case "dokploy.replace-agent": {
      // The service that is there, never another of its name: its volume holds what the agent has not sent yet.
      const service = await composeNamed(place, value(step, "name"));
      if (service === undefined) throw new Error(`There is no service ${value(step, "name")} to change.`);
      const environment = file(step, "environment") ?? "";
      await redeployCompose(place.owner, service, file(step, "compose.yml") ?? "", environment);
      return {};
    }
    case "dokploy.run-job": {
      const database = await databaseOf(place, value(step, "nextTo"));
      const service = await deploy(place, step, text(database, "environmentId"));
      return jobOutcome(place, service, step);
    }
    case "dokploy.run-job-with-data-volume": {
      // The volume helper first, deleted without its volumes: the data volume it created stays for the job.
      const database = await databaseOf(place, value(step, "nextTo"));
      const helper = value(step, "volumeHelper");
      await deleteKeepingVolumes(place, helper);
      await deploy(place, step, text(database, "environmentId"), helper, "volume.compose.yml");
      await deleteKeepingVolumes(place, helper);
      const service = await deploy(place, step, text(database, "environmentId"));
      return jobOutcome(place, service, step);
    }
    case "dokploy.create-database":
      return createLike(place, step);
    case "dokploy.start-database": {
      const postgresId = text(await databaseOf(place, value(step, "database")), "postgresId");
      // Marked first, as the step says, then started.
      await place.owner.post("postgres.update", { postgresId, description: value(step, "description") });
      await deployDatabase(place, postgresId);
      return {};
    }
    case "dokploy.delete-database":
      return deleteByHand(place, step);
    case "dokploy.delete-job":
    case "dokploy.delete-agent": {
      const service = await composeNamed(place, value(step, "name"));
      if (service !== undefined) await deleteCompose(place.owner, service);
      return {};
    }
    case "dokploy.configure-database":
      await configure(place, step);
      return {};
    case "dokploy.stop-database": {
      // Stopped, not deleted: its data stays on its volume.
      const database = await databaseOf(place, value(step, "database"));
      const postgresId = text(database, "postgresId");
      if (database.applicationStatus !== "idle") await place.owner.post("postgres.stop", { postgresId }, 900_000);
      return {};
    }
    case "dokploy.restart-database": {
      const postgresId = text(await databaseOf(place, value(step, "database")), "postgresId");
      await deployDatabase(place, postgresId);
      return {};
    }
    default:
      throw new Error(`The trial does not know how to apply ${step.message} by hand.`);
  }
}

// What the plans of the procedures share: the names of what they create, how their jobs reach a database, and the
// jobs that wait for a database to answer before anything else.

import type { DatabaseAccess, Engine } from "../seams/engine.js";
import type { JobTask } from "../seams/jobs.js";
import {
  type DatabaseDetails,
  type DatabaseHandle,
  handleKey,
  type JobDefinition,
  type KnownDatabase,
} from "../seams/platform.js";
import { DERIVED_NAME_ROOM, type ResourceName, resourceName } from "../seams/values.js";
import { type ProcedureId, ProcedureRefusedError } from "./plan.js";

const MAX_NAME_LENGTH = 63;

/**
 * The name of what a procedure creates, `pitrus-<purpose>-<procedure>[-<detail>]`, which leaves room for a name the
 * adapter derives from it (`derivedResourceName`).
 *
 * @throws If the name would leave no room for a derived name: the purposes and details of the plans are short enough
 *   for any procedure identifier.
 */
export function procedureResourceName(id: ProcedureId, purpose: string, detail?: string): ResourceName {
  const name = resourceName({ purpose, owner: id, ...(detail === undefined ? {} : { detail }) });
  if (name.length > MAX_NAME_LENGTH - DERIVED_NAME_ROOM) {
    throw new Error("The name of what a procedure creates leaves room for a name derived from it.");
  }
  return name;
}

/** A database reached through its main account. */
export function mainAccess(database: DatabaseDetails, host = database.host): DatabaseAccess {
  if (database.mainPassword === undefined) {
    throw new ProcedureRefusedError(
      "main-password-missing",
      "The main password of the database is not known, and the jobs of the procedure reach it with it.",
    );
  }
  return { host, port: database.port, account: database.mainUser, password: database.mainPassword };
}

/** What the shell knows of a database read from the platform or entered by the person. */
export function knownOf(database: DatabaseDetails): KnownDatabase {
  return {
    ref: database.ref,
    image: database.image,
    host: database.host,
    dataVolumes: [...database.dataVolumes],
    dataPath: database.dataPath,
    server: database.server,
  };
}

/** What the shell knows of a database, keyed by its handle. */
export function knownBy(handle: DatabaseHandle, known: KnownDatabase): Record<string, KnownDatabase> {
  return { [handleKey(handle)]: known };
}

/**
 * Refuses a database detached from the platform's network: neither a job nor the agent would reach it, and a copy of
 * it would be detached too, out of reach of the last tasks of a restore.
 */
export function requireNetwork(database: DatabaseDetails): void {
  if (database.onPlatformNetwork === false) {
    throw new ProcedureRefusedError(
      "detached-database",
      "The database is detached from the platform's network: no job nor agent can reach it, nor a copy of it.",
    );
  }
}

/** Refuses a version the engine does not support. */
export function requireVersion(engine: Engine, version: string): void {
  if (!engine.supports(version)) {
    throw new ProcedureRefusedError("unsupported-version", "The engine does not support this version of the database.");
  }
}

/**
 * Orders the tasks of a job after others: a task that waits for none waits for those given, so that it starts only
 * once they succeeded.
 *
 * @throws If two tasks share a name.
 */
export function after(first: readonly JobTask[], then: readonly JobTask[]): JobTask[] {
  const names = first.map((task) => task.name);
  const tasks = [...first, ...then.map((task) => (task.after.length === 0 ? { ...task, after: names } : task))];
  if (new Set(tasks.map((task) => task.name)).size !== tasks.length) {
    throw new Error("Two tasks of a job share a name.");
  }
  return tasks;
}

/**
 * The tasks that wait for databases to answer, one per database, named by the caller: what comes after a start or a
 * restart starts only once the database answers, since a start the platform reports done may still fail.
 */
export function readiness(engine: Engine, waits: readonly (readonly [string, DatabaseAccess])[]): JobTask[] {
  return waits.map(([name, access]) => ({ ...engine.waitUntilReady(access), name }));
}

/** A job of a procedure for a database: the tasks, after one that waits for the database to answer. */
export function jobFor(
  name: ResourceName,
  database: DatabaseHandle,
  agentImage: string,
  engine: Engine,
  access: DatabaseAccess,
  tasks: readonly JobTask[],
): JobDefinition {
  return { name, database, agentImage, tasks: after(readiness(engine, [["ready", access]]), tasks) };
}

/** The task of a job whose exit code answers a check: the engine's task, under a name the plan reads. */
export const CHECK_TASK = "check";

/**
 * The task of activation's first check that compares the version the database runs with the one the person chose:
 * when it fails, the step is blocked with `job-failed`, and the interface reads this task's state in the job's report.
 */
export const VERSION_TASK = "version";

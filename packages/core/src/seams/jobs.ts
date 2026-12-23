// What a job is made of (docs/adr/0005-platform-seam.md): tasks the engine writes and the core adds to, which the
// platform deploys as one short-lived service.

import type { Secret } from "./values.js";

/** The image a task runs on: the agent image, or the image of the database the job is for. */
export type TaskImage = "agent" | "database";

/** A variable of a task. A secret one is handed to the platform as such and never shown in a manual instruction. */
export interface TaskVariable {
  readonly name: string;
  readonly value: string | Secret;
}

/** One container of a job: a script run once on an image. */
/**
 * A file a task reads, mounted read-only at its path: for what grows with the database (a list of objects, of
 * segments), which no variable carries, since the system bounds a variable's value (128 KiB on Linux) and every
 * variable together. Its content is not secret: it travels as the platform describes the job.
 */
export interface TaskFile {
  /** An absolute path of letters, digits, `.`, `_`, `/` and `-`, outside the task's volumes. */
  readonly path: string;
  readonly content: string;
}

export interface JobTask {
  /** Its name in the job: lower-case letters, digits and hyphens. */
  readonly name: string;
  readonly image: TaskImage;
  /** A POSIX shell script, run with `sh`. Its exit code is the task's result. */
  readonly script: string;
  readonly variables: readonly TaskVariable[];
  /** The files the task reads, besides its variables. */
  readonly files?: readonly TaskFile[];
  /**
   * Where the data volume of the job's database is mounted in the container, if the task needs it: only before the
   * database's first start, at the path the database's own container mounts it (`DatabaseDetails.dataPath`).
   */
  readonly dataVolumePath?: string;
  /**
   * Where the job's work volume is mounted in the container, if the task needs it. The work volume belongs to the
   * job: created with it, shared by its tasks whatever their image, deleted with it. It is how a task on the agent
   * image hands what it downloaded and decrypted to a task on the database image.
   */
  readonly workPath?: string;
  /** Whether the task reaches databases through the platform's network. */
  readonly network: boolean;
  /** The tasks of the same job that must succeed before this one starts. */
  readonly after: readonly string[];
}

/**
 * The line the platform's wrapper of a task prints last, whatever the script did: `pitrus-job-result <task> <code>`.
 * Read where the platform keeps no exit code.
 */
export const JOB_RESULT_MARKER = "pitrus-job-result";

const EXIT_CODE = /^\d{1,3}$/u;

/**
 * Reads the exit code a task reported in its logs, or `undefined` if it stopped without reporting one. Only the last
 * line that is not empty counts, since the wrapper prints the marker last: a marker the script printed itself earlier
 * is not a result. The code is a decimal integer from 0 to 255.
 */
export function reportedExitCode(task: string, logs: readonly string[]): number | undefined {
  const last = logs.findLast((line) => line.trim().length > 0)?.trim();
  const prefix = `${JOB_RESULT_MARKER} ${task} `;
  if (last?.startsWith(prefix) !== true) {
    return undefined;
  }
  const text = last.slice(prefix.length);
  const code = Number(text);
  return EXIT_CODE.test(text) && code <= 255 ? code : undefined;
}

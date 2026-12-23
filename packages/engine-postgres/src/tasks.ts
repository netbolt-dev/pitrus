// The tasks the engine writes for jobs (docs/adr/0013-postgresql-engine.md): a constant script (scripts.ts) and the
// variables that carry every value, the passwords as secrets.

import type {
  ActivationRequest,
  DatabaseAccess,
  JobTask,
  NoteTask,
  RestorePlan,
  RestoreRequest,
  StartupSetting,
  StoredBackup,
  StoredSegment,
  TaskVariable,
} from "@pitrus/core";

import { formatLsn, lineageOf, parsePosition, type PostgresPosition } from "./positions.js";
import { scramVerifier } from "./scram.js";
import {
  CHECK_IMAGE,
  CHECK_REPLICATION,
  CHECK_SETTINGS,
  CHECK_VERSION,
  CREATE_REPLICATION_ACCOUNT,
  FINISH_RESTORE,
  RECONSTRUCT,
  RESTORE_SUMMARY,
  SECRET_COMMAND_IN_FILE,
  WAIT_UNTIL_READY,
} from "./scripts.js";
import { checkRoleName, checkSettings } from "./settings.js";
import { familyOf, FIRST_INCREMENTAL_MAJOR, latestRelease } from "./versions.js";

/** libpq's variables for a task that reaches one database. */
function accessVariables(access: DatabaseAccess): TaskVariable[] {
  return [
    { name: "PGHOST", value: access.host },
    { name: "PGPORT", value: String(access.port) },
    { name: "PGUSER", value: access.account },
    { name: "PGPASSWORD", value: access.password },
  ];
}

function networkTask(name: string, image: JobTask["image"], script: string, variables: TaskVariable[]): JobTask {
  return { name, image, script, variables, network: true, after: [] };
}

/** The tasks of the activation job: the replication account and the slot, then a check of its connection. */
export function activationTasks(request: ActivationRequest, slot: string): JobTask[] {
  const role = checkRoleName(request.replication.account);
  return [
    networkTask("create-replication-account", "agent", CREATE_REPLICATION_ACCOUNT, [
      ...accessVariables(request.main),
      { name: "PITRUS_ROLE", value: role },
      { name: "PITRUS_ROLE_VERIFIER", value: scramVerifier(request.replication.password) },
      { name: "PITRUS_SLOT", value: slot },
    ]),
    {
      ...networkTask("check-replication", "agent", CHECK_REPLICATION, [
        ...accessVariables({ ...request.main, account: role, password: request.replication.password }),
      ]),
      after: ["create-replication-account"],
    },
  ];
}

/** The task that checks the settings in effect. */
export function checkSettingsTask(access: DatabaseAccess, settings: readonly StartupSetting[]): JobTask {
  checkSettings(settings);
  return networkTask("check-settings", "agent", CHECK_SETTINGS, [
    ...accessVariables(access),
    { name: "PITRUS_SETTINGS", value: settings.map(({ name, value }) => `${name}=${value}`).join("\n") },
  ]);
}

/** The task that checks the database runs a version of the family of `version`. */
export function checkVersionTask(access: DatabaseAccess, version: string): JobTask {
  return networkTask("check-version", "agent", CHECK_VERSION, [
    ...accessVariables(access),
    { name: "PITRUS_FAMILY", value: familyOf(version) },
  ]);
}

/**
 * The settings that run a command to give a secret, which a restore neutralizes when a configuration file sets them
 * (docs/adr/0021): the passphrase of the server's TLS key, and the key of pgsodium.
 */
export const SECRET_COMMAND_SETTINGS: readonly string[] = Object.freeze([
  "ssl_passphrase_command",
  "pgsodium.getkey_script",
]);

/** The tasks that note, before activation, a setting of {@link SECRET_COMMAND_SETTINGS} set in a configuration file. */
export function activationNoteTasks(access: DatabaseAccess): NoteTask[] {
  return SECRET_COMMAND_SETTINGS.map((setting, index) => ({
    task: networkTask(`secret-command-${String(index + 1)}`, "agent", SECRET_COMMAND_IN_FILE, [
      ...accessVariables(access),
      { name: "PITRUS_SETTING", value: setting },
    ]),
    note: { code: "secret-command-in-file", setting },
  }));
}

/** The task that waits until a database answers. */
export function waitUntilReadyTask(access: DatabaseAccess): JobTask {
  return networkTask("wait-until-ready", "agent", WAIT_UNTIL_READY, accessVariables(access));
}

/** The task that counts the rows of every table. */
export function restoreSummaryTask(access: DatabaseAccess): JobTask {
  return networkTask("restore-summary", "agent", RESTORE_SUMMARY, accessVariables(access));
}

// A file the restore job left in its work volume: relative, without `.` or `..` parts, nothing a script could misread.
const FILE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/u;

function checkFile(file: string): string {
  if (!FILE.test(file) || file.split("/").some((part) => part === "." || part === "..")) {
    throw new Error(`${file} is not a file name a restore accepts.`);
  }
  return file;
}

/** The target, as PostgreSQL reads it, and as pg_waldump writes the end times of transactions. */
export function targetTexts(target: Date): { setting: string; waldump: string } {
  if (Number.isNaN(target.getTime())) {
    throw new Error("The restore target is not a valid instant.");
  }
  const iso = target.toISOString();
  const text = `${iso.slice(0, 10)} ${iso.slice(11, 19)}.${iso.slice(20, 23)}000`;
  return { setting: `${text}+00`, waldump: text };
}

function segmentLine(segment: StoredSegment, position: PostgresPosition): string {
  const lsn = formatLsn(position.lsn);
  return `${checkFile(segment.file)} ${String(position.timeline)} ${lsn} ${segment.complete ? "1" : "0"}`;
}

function checkChain(backups: readonly StoredBackup[], segments: readonly StoredSegment[], major: number): void {
  const lineages = new Set(
    [
      ...backups.flatMap((backup) => [backup.start, backup.end]),
      ...segments.flatMap((segment) => [segment.start, segment.end]),
    ].map((position) => lineageOf(parsePosition(position))),
  );
  if (lineages.size > 1) {
    throw new Error("A restore reads backups and segments of one lineage.");
  }
  for (const [index, backup] of backups.entries()) {
    checkFile(backup.file);
    if ((index === 0) !== (backup.kind === "full")) {
      throw new Error("A restore starts from one full backup, followed by incremental ones.");
    }
  }
  if (backups.length > 1 && major < FIRST_INCREMENTAL_MAJOR) {
    throw new Error(`PostgreSQL ${String(major)} takes no incremental backups.`);
  }
  for (const [index, segment] of segments.entries()) {
    if (!segment.complete && index !== segments.length - 1) {
      throw new Error("Only the last segment of a restore may be partial.");
    }
  }
}

/** The engine's phases of a restore: reconstruct before the first start, then finish once the database is open. */
/**
 * The image check of a restore (`RestorePlan.imageCheck`): on the database image, the release of its binaries against
 * the latest that wrote the chains.
 *
 * @throws If the versions are not supported, or belong to two families.
 */
export function imageCheckTask(writtenBy: readonly string[]): JobTask {
  const latest = latestRelease(writtenBy);
  return {
    name: "check-image",
    image: "database",
    script: CHECK_IMAGE,
    variables: [
      { name: "PITRUS_FAMILY", value: latest.family },
      { name: "PITRUS_MINOR", value: String(latest.minor) },
      { name: "PITRUS_WRITTEN_BY", value: latest.version },
    ],
    network: false,
    after: [],
  };
}

/** The file of the work volume where the reconstruction reads the backups, one file name a line, the full one first. */
const BACKUPS_FILE = "restore-backups";
/** Where it reads the segments, one `file timeline position complete` a line, in order. */
const SEGMENTS_FILE = "restore-segments";

export function restorePlan(request: RestoreRequest, major: number, recoveryWaitSeconds: number): RestorePlan {
  checkChain(request.backups, request.segments, major);
  const target = targetTexts(request.target);
  const segments = request.segments.map((segment) => segmentLine(segment, parsePosition(segment.start)));
  const leftOut = request.leftOut.map((name) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name))
      throw new Error("A variable left out has a name Pitrus does not read.");
    return name;
  });
  const pgdata = request.startup.environment?.findLast((variable) => variable.name === "PGDATA")?.value.reveal();
  return {
    imageCheck: imageCheckTask(request.writtenBy),
    // The lists grow with the chain: in files of the work volume, which the restore's download writes from its inputs,
    // never in the job's definition, which a platform passes in a bounded command (docs/adr/0040).
    workFiles: [
      { name: BACKUPS_FILE, content: request.backups.map((backup) => `${backup.file}\n`).join("") },
      { name: SEGMENTS_FILE, content: segments.map((line) => `${line}\n`).join("") },
    ],
    phases: [
      {
        when: "before-start",
        tasks: [
          {
            name: "reconstruct",
            image: "database",
            script: RECONSTRUCT,
            variables: [
              { name: "PITRUS_DATA", value: request.dataPath },
              // The copy's own data directory, where its start-up moves it within the data volume.
              ...(pgdata === undefined ? [] : [{ name: "PITRUS_PGDATA", value: pgdata }]),
              { name: "PITRUS_WORK", value: request.workPath },
              { name: "PITRUS_MAJOR", value: String(major) },
              { name: "PITRUS_TARGET", value: target.setting },
              { name: "PITRUS_TARGET_TEXT", value: target.waldump },
              { name: "PITRUS_BACKUPS_FILE", value: `${request.workPath}/${BACKUPS_FILE}` },
              { name: "PITRUS_SEGMENTS_FILE", value: `${request.workPath}/${SEGMENTS_FILE}` },
              { name: "PITRUS_LEFT_OUT", value: leftOut.join(",") },
            ],
            dataVolumePath: request.dataPath,
            workPath: request.workPath,
            network: false,
            after: [],
          },
        ],
      },
      {
        when: "after-start",
        tasks: [
          networkTask("finish-restore", "agent", FINISH_RESTORE, [
            ...accessVariables(request.database),
            { name: "PITRUS_WAIT_SECONDS", value: String(recoveryWaitSeconds) },
          ]),
        ],
      },
    ],
  };
}

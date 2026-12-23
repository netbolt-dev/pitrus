#!/usr/bin/env node
// `pnpm --filter @pitrus/restore-cli restore -- --database <name> --repository-database <id> --target <minute> --id <id>
// --agent-image <image> [--image <image>] [--clean-up | --keep-jobs] [--job-logs <file>]`: restores a database of
// Dokploy next to it, to a minute, without the interface. `--image` gives the copy another image than the original's:
// a later release of the same family, when the original runs an older one than the release that wrote the chains,
// which the restore's first task refuses. A development tool, never shipped in an image. Its secrets come from its
// environment, never from its arguments, which the shell keeps in its history:
//
// - DOKPLOY_URL and DOKPLOY_API_KEY: the panel and the key of the member that Pitrus acts as;
// - PITRUS_MASTER_PRIVATE_KEY: the master private key, which opens the chain keys;
// - PITRUS_S3_ENDPOINT, PITRUS_S3_REGION, PITRUS_S3_BUCKET, PITRUS_S3_PREFIX, PITRUS_S3_ACCESS_KEY,
//   PITRUS_S3_SECRET_KEY, PITRUS_S3_PATH_STYLE: the repository, as the agent reaches it, given to the job's download;
// - PITRUS_DOKPLOY_CREATION_LOCK, optional: the folder of the lock that the processes of the machine creating services
//   on the same Dokploy share, such as the trials that run beside this tool; its creations then wait for theirs.
//
// `--database` is the name of the original as the member's key lists it. The tool prints the procedure's steps, then
// the logs of the jobs' tasks, every secret it knows masked (its keys, the chain keys it opens, the main password),
// and exits with 0 once the copy is restored. A restore that stops has its jobs deleted, their logs read first, since
// they hold the chain keys and the storage's keys; the copy stays. `--clean-up` deletes the copy too; `--keep-jobs`
// keeps the jobs and names them with the kinds of secrets they hold. `--job-logs` also writes the logs of the jobs'
// tasks, as the platform gave them, unmasked, to a new file only its owner reads, created before the restore starts:
// for a trial that searches them for its own secrets, which this tool does not all know.
//
// The tool keeps the procedure's progress in memory: a run again with the same `--id` is a new procedure. After a
// stop on a copy the key does not see (`CreatedServiceHidden`), wait for the owner of Dokploy to open it to the member
// or delete it before running the tool again, or it may create a second copy beside it.

import { type FileHandle, open, rm } from "node:fs/promises";
import { parseArgs } from "node:util";

import {
  databaseId,
  type Engine,
  type ObjectStorage,
  type PlatformSession,
  type ProcedureEvent,
  procedureId,
  PrivateKey,
  Secret,
  type TaskVariable,
} from "@pitrus/core";
import { PostgresEngine } from "@pitrus/engine-postgres";
import { DokployPlatform } from "@pitrus/platform-dokploy";
import { S3ObjectStorage } from "@pitrus/storage-s3";

import type { DeployedJob, KeptLogs } from "./keeping-session.js";
import { OutsideWindowError, restore, RestoreFailedError } from "./restore.js";

type Environment = Readonly<Record<string, string | undefined>>;

/** The settings of the tool, read from its arguments and its environment. */
export interface CliSettings {
  readonly dokployUrl: string;
  readonly apiKey: Secret;
  readonly masterKey: PrivateKey;
  readonly storage: {
    readonly endpoint: string;
    readonly region: string;
    readonly bucket: string;
    readonly prefix: string;
    readonly accessKey: Secret;
    readonly secretKey: Secret;
    readonly pathStyle: boolean;
  };
  readonly storageVariables: readonly TaskVariable[];
  readonly database: string;
  readonly repositoryDatabase: string;
  readonly target: Date;
  readonly id: string;
  readonly agentImage: string;
  readonly image?: string;
  readonly onStop: "delete-jobs" | "clean-up" | "keep-jobs";
  readonly jobLogs?: string;
  /** The folder of the lock of the creations across the processes of the machine (`DokployPlatformOptions`). */
  readonly creationLock?: string;
}

/** The settings are wrong: the message lists every problem, by name, without a value. */
export class CliError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`The restore cannot start:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    this.name = "CliError";
  }
}

const MINUTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::00(?:\.000)?)?Z$/u;

/**
 * Reads the tool's settings.
 *
 * @throws {CliError} With every problem found.
 */
export function readCliSettings(args: readonly string[], environment: Environment): CliSettings {
  const problems: string[] = [];
  let values: Record<string, string | boolean | undefined> = {};
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        database: { type: "string" },
        "repository-database": { type: "string" },
        target: { type: "string" },
        id: { type: "string" },
        "agent-image": { type: "string" },
        image: { type: "string" },
        "clean-up": { type: "boolean" },
        "keep-jobs": { type: "boolean" },
        "job-logs": { type: "string" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    problems.push(error instanceof Error ? error.message : "The arguments are wrong.");
  }
  const argument = (name: string): string => {
    const value = values[name];
    if (typeof value !== "string" || value === "") {
      problems.push(`--${name} is missing.`);
      return "";
    }
    return value;
  };
  const variable = (name: string): string => {
    const value = environment[name];
    if (value === undefined || value === "") {
      problems.push(`${name} is missing.`);
      return "";
    }
    return value;
  };
  const target = argument("target");
  if (target !== "" && !MINUTE.test(target)) {
    problems.push("--target is a minute in UTC, such as 2026-12-19T10:31Z.");
  }
  const id = argument("id");
  if (id !== "") {
    try {
      procedureId(id);
    } catch (error) {
      problems.push(`--id: ${error instanceof Error ? error.message : "not a procedure identifier."}`);
    }
  }
  const repositoryDatabase = argument("repository-database");
  const masterText = variable("PITRUS_MASTER_PRIVATE_KEY");
  let masterKey: PrivateKey | undefined;
  if (masterText !== "") {
    try {
      masterKey = PrivateKey.parse(masterText);
    } catch {
      problems.push("PITRUS_MASTER_PRIVATE_KEY is not a hybrid post-quantum private key.");
    }
  }
  const prefix = environment.PITRUS_S3_PREFIX ?? "";
  const pathStyle = (environment.PITRUS_S3_PATH_STYLE ?? "true") !== "false";
  const storage = {
    endpoint: variable("PITRUS_S3_ENDPOINT"),
    region: variable("PITRUS_S3_REGION"),
    bucket: variable("PITRUS_S3_BUCKET"),
    prefix,
    accessKey: Secret.of(variable("PITRUS_S3_ACCESS_KEY")),
    secretKey: Secret.of(variable("PITRUS_S3_SECRET_KEY")),
    pathStyle,
  };
  const settings = {
    dokployUrl: variable("DOKPLOY_URL"),
    apiKey: Secret.of(variable("DOKPLOY_API_KEY")),
    storage,
    storageVariables: [
      { name: "PITRUS_S3_ENDPOINT", value: storage.endpoint },
      { name: "PITRUS_S3_REGION", value: storage.region },
      { name: "PITRUS_S3_BUCKET", value: storage.bucket },
      ...(prefix === "" ? [] : [{ name: "PITRUS_S3_PREFIX", value: prefix }]),
      { name: "PITRUS_S3_ACCESS_KEY", value: storage.accessKey },
      { name: "PITRUS_S3_SECRET_KEY", value: storage.secretKey },
      { name: "PITRUS_S3_PATH_STYLE", value: String(pathStyle) },
    ],
    database: argument("database"),
    repositoryDatabase,
    target: new Date(target),
    id,
    agentImage: argument("agent-image"),
    ...(typeof values.image === "string" ? { image: values.image } : {}),
    onStop:
      values["clean-up"] === true
        ? ("clean-up" as const)
        : values["keep-jobs"] === true
          ? ("keep-jobs" as const)
          : ("delete-jobs" as const),
    ...(typeof values["job-logs"] === "string" ? { jobLogs: values["job-logs"] } : {}),
    ...(environment.PITRUS_DOKPLOY_CREATION_LOCK === undefined || environment.PITRUS_DOKPLOY_CREATION_LOCK === ""
      ? {}
      : { creationLock: environment.PITRUS_DOKPLOY_CREATION_LOCK }),
  };
  if (values["clean-up"] === true && values["keep-jobs"] === true) {
    problems.push("--clean-up and --keep-jobs exclude each other.");
  }
  if (repositoryDatabase !== "") {
    try {
      databaseId(repositoryDatabase);
    } catch {
      problems.push("--repository-database is not a database identifier of the repository.");
    }
  }
  if (problems.length > 0 || masterKey === undefined) {
    throw new CliError(problems.length > 0 ? problems : ["The settings are incomplete."]);
  }
  return { ...settings, masterKey };
}

/** What the tool acts through: Dokploy, the bucket and PostgreSQL, or fakes for its tests. */
export interface Services {
  readonly open: (apiKey: Secret) => PlatformSession;
  readonly storage: ObjectStorage;
  readonly engine: Engine;
}

function realServices(settings: CliSettings): Services {
  const platform = new DokployPlatform({
    url: settings.dokployUrl,
    ...(settings.creationLock === undefined ? {} : { creationLock: settings.creationLock }),
  });
  return {
    open: (apiKey) => platform.open(apiKey),
    storage: new S3ObjectStorage(settings.storage),
    engine: new PostgresEngine(),
  };
}

/** Runs the tool; resolves with its exit code. */
export async function main(
  args: readonly string[],
  environment: Environment,
  output: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
  services: (settings: CliSettings) => Services = realServices,
): Promise<number> {
  let settings: CliSettings;
  try {
    settings = readCliSettings(args, environment);
  } catch (error) {
    output(error instanceof CliError ? error.message : "The settings could not be read.");
    return 2;
  }
  const secrets: string[] = [];
  const mask = (text: string): void => {
    if (text.length < 4 || secrets.includes(text)) return;
    secrets.push(text);
    // The longest first, so that a secret that holds another is masked whole.
    secrets.sort((a, b) => b.length - a.length);
  };
  for (const secret of [settings.apiKey, settings.storage.accessKey, settings.storage.secretKey]) mask(secret.reveal());
  mask(settings.masterKey.reveal());
  const print = (line: string): void => {
    output(secrets.reduce((masked, secret) => masked.replaceAll(secret, "[secret]"), line));
  };
  // The file of the jobs' logs is created before anything runs: a path that cannot be written stops the tool now,
  // not after a restore.
  let jobLogs: FileHandle | undefined;
  /** Whether a job's logs went to the file: one the tool created and left empty is removed at the end. */
  const jobLogsState = { written: false };
  if (settings.jobLogs !== undefined) {
    try {
      jobLogs = await open(settings.jobLogs, "wx", 0o600);
    } catch {
      print("--job-logs names a file that exists already, or one the tool cannot create.");
      return 2;
    }
  }
  try {
    // Built inside: a storage the settings describe wrongly still closes the file of the logs, and removes it.
    const { open: openSession, storage, engine } = services(settings);
    const session = openSession(settings.apiKey);
    const named = (await session.listDatabases()).filter((database) => database.name === settings.database);
    const [original] = named;
    if (original === undefined || named.length > 1) {
      print(
        named.length > 1 ? "Two databases the key lists bear this name." : "The key lists no database of this name.",
      );
      return 2;
    }
    const outcome = await restore({
      session,
      storage,
      storageVariables: settings.storageVariables,
      masterKey: settings.masterKey,
      engine,
      database: original.ref,
      repositoryDatabase: databaseId(settings.repositoryDatabase),
      target: settings.target,
      id: procedureId(settings.id),
      agentImage: settings.agentImage,
      ...(settings.image === undefined ? {} : { image: settings.image }),
      onStop: settings.onStop,
      onSecret: (secret) => {
        mask(secret.reveal());
      },
      onSource: (source) => {
        print(
          `source: chain ${source.chain}, ${String(source.backups)} backup(s), ${String(source.segments)} segment(s), ` +
            `the last ${source.lastSegment}; chain keys opened: ${source.keys.join(", ")}`,
        );
      },
      now: new Date(),
      onEvent: (event: ProcedureEvent) => {
        print(`step ${event.step}: ${event.event}${event.detail === undefined ? "" : ` (${event.detail})`}`);
      },
    });
    await showLogs(outcome.logs);
    const result = outcome.result;
    print(
      `restore ${result.state}: ${outcome.copy}` +
        (result.state === "blocked" ? ` (blocked at ${result.step}: ${result.reason})` : ""),
    );
    if (outcome.cleanedUp !== undefined) print(`clean-up ${outcome.cleanedUp.state}`);
    showKeptJobs(outcome.keptJobs ?? []);
    return result.state === "finished" ? 0 : 1;
  } catch (error) {
    if (error instanceof RestoreFailedError) {
      await showLogs(error.logs);
      showKeptJobs(error.keptJobs);
    }
    print(error instanceof OutsideWindowError ? error.message : `The restore failed: ${errorText(error)}`);
    return 1;
  } finally {
    await jobLogs?.close();
    if (jobLogs !== undefined && settings.jobLogs !== undefined && !jobLogsState.written) await rm(settings.jobLogs);
  }

  async function showLogs(kept: readonly KeptLogs[]): Promise<void> {
    for (const logs of kept) {
      print(`--- ${logs.job} / ${logs.task}`);
      for (const line of logs.lines) print(line);
    }
    if (jobLogs !== undefined && kept.length > 0) {
      const text = kept.flatMap((logs) => [`--- ${logs.job} / ${logs.task}`, ...logs.lines]).join("\n");
      await jobLogs.writeFile(`${text}\n`);
      jobLogsState.written = true;
    }
  }

  function showKeptJobs(jobs: readonly DeployedJob[]): void {
    for (const { job, secrets: names } of jobs) {
      print(
        `job kept: ${job}` +
          (names.length === 0 ? ", with no secret" : `, with secrets in its variables: ${names.join(", ")}`) +
          ". Delete it once read.",
      );
    }
  }
}

function errorText(error: unknown): string {
  if (!(error instanceof Error)) return "an error that is not an Error";
  return error.cause instanceof Error ? `${error.message} ${error.cause.message}` : error.message;
}

if (import.meta.url === `file://${process.argv[1] ?? ""}`) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}

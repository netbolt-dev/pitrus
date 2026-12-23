// What the trials of a restore share: the development tool (`apps/restore-cli`) run as a program with the member's
// key, its secrets in its environment; the minute between two writes; the source and the keys a restore reads; and the
// restored copy the tool leaves. `restore` (the end criterion of S11) and `s13` (a remote server) use them.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ageStreamEncryption,
  readVerifiedObject,
  restoreSource,
  type RestoreSource,
  unsealChainKey,
} from "@pitrus/core";

import type { LiveClient } from "../src/access.js";
import { servicesOf, sleep, text } from "../src/dokploy.js";
import { creationLockFolder } from "../src/run-lock.js";
import type { KnownSecret } from "../src/secrets.js";
import type { AgentTrial, TrialDatabase } from "../src/trial.js";

/** The development tool, built by the script that runs this trial. */
export const RESTORE_CLI = fileURLToPath(new URL("../../restore-cli/dist/main.js", import.meta.url));

/** A minute as the tool takes it: `2026-12-19T10:31Z`. */
export const minuteText = (date: Date): string => `${date.toISOString().slice(0, 16)}Z`;

/** Writes in every database, then again once a minute has passed: the minute between the two writes, by the server. */
export async function aroundMinute(
  trial: AgentTrial,
  name: string,
): Promise<{ target: Date; after: Map<number, Date> }> {
  const before = await trial.write(trial.databases, `${name}-before`);
  const latest = Math.max(...[...before.values()].map((date) => date.getTime()));
  const target = new Date(Math.floor(latest / 60_000) * 60_000 + 60_000);
  for (let attempt = 0; ; attempt++) {
    await sleep(Math.max(target.getTime() - Date.now(), 0) + 5_000);
    const after = await trial.write(trial.databases, `${name}-after${String(attempt)}`);
    if ([...after.values()].every((date) => date.getTime() > target.getTime())) return { target, after };
    if (attempt >= 3) throw new Error("The databases' clocks do not pass the minute.");
  }
}

/** What a run of the tool gave: its exit code, what it printed, and the logs of its jobs, unmasked. */
export interface Run {
  readonly code: number | null;
  readonly lines: readonly string[];
  readonly jobLogs: readonly string[];
}

/** What the tool says it reads: the state of its last segment and the chains whose keys it opens. */
export function sourceLine(run: Run): { readonly last: string; readonly keys: readonly string[] } | undefined {
  for (const line of run.lines) {
    const match = /^source: .*, the last (complete|current); chain keys opened: (.*)$/u.exec(line);
    if (match !== null) return { last: match[1] ?? "", keys: (match[2] ?? "").split(", ").filter(Boolean) };
  }
  return undefined;
}

/** Runs the tool, its secrets in its environment, never in its arguments. */
export async function runTool(trial: AgentTrial, args: readonly string[]): Promise<Run> {
  const folder = await mkdtemp(join(tmpdir(), "pitrus-restore-"));
  const jobLogs = join(folder, "jobs.log");
  try {
    const child = spawn(process.execPath, [RESTORE_CLI, ...args, "--job-logs", jobLogs], {
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: process.env.HOME ?? "/",
        DOKPLOY_URL: trial.access.url,
        DOKPLOY_API_KEY: trial.access.member.reveal(),
        PITRUS_MASTER_PRIVATE_KEY: trial.master.privateKey.reveal(),
        PITRUS_S3_ENDPOINT: trial.bucket.endpoint,
        PITRUS_S3_REGION: trial.bucket.region,
        PITRUS_S3_BUCKET: trial.bucket.bucket,
        PITRUS_S3_PREFIX: trial.prefix,
        PITRUS_S3_ACCESS_KEY: trial.bucket.accessKey.reveal(),
        PITRUS_S3_SECRET_KEY: trial.bucket.secretKey.reveal(),
        // Its creations wait for those of the other trials of the machine, and theirs for its.
        PITRUS_DOKPLOY_CREATION_LOCK: creationLockFolder(),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    const code = await new Promise<number | null>((resolve) => child.on("exit", resolve));
    const logs = await readFile(jobLogs, "utf8").catch(() => "");
    return { code, lines: output.split("\n").filter(Boolean), jobLogs: logs.split("\n").filter(Boolean) };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * The keys of every chain of a database, any of which a restore may open: secrets of the trial too, given to the fetch
 * task. All of them, since the tool chooses its source later than the trial reads it.
 */
export async function chainKeys(trial: AgentTrial, database: TrialDatabase): Promise<KnownSecret[]> {
  const keys: KnownSecret[] = [];
  for (const chain of await trial.chains(database)) {
    const sealed = await readVerifiedObject(trial.storage, chain.sealedKeyObject);
    const key = await unsealChainKey(ageStreamEncryption, sealed, trial.master.privateKey);
    keys.push({ what: `the key of the chain ${chain.chain}`, value: key.reveal() });
  }
  return keys;
}

/** The source of a restore of a database to a minute, from the repository. */
export async function sourceOf(trial: AgentTrial, database: TrialDatabase, target: Date): Promise<RestoreSource> {
  const source = restoreSource(await trial.chains(database), target, { engine: trial.engine, now: new Date() });
  if (source === undefined) throw new Error(`PostgreSQL ${String(database.version)} does not restore to the minute.`);
  return source;
}

/** The restored copy of a procedure, as the member reads it, with its service's identifier. */
export async function copyOf(
  trial: AgentTrial,
  owner: LiveClient,
  database: TrialDatabase,
  name: string,
): Promise<{ readonly copy: TrialDatabase; readonly postgresId: string } | undefined> {
  const summary = (await trial.session.listDatabases()).find((item) => item.name === name);
  if (summary === undefined) return undefined;
  const details = await trial.session.readDatabase({ ref: summary.ref });
  const service = (await servicesOf(owner, trial.environmentId, "postgres")).find((item) => item.name === name);
  if (details === undefined || service === undefined) return undefined;
  return {
    copy: { ...database, details, postgresId: text(service, "postgresId") },
    postgresId: text(service, "postgresId"),
  };
}

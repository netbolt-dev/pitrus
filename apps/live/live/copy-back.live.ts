// `pnpm --filter @pitrus/live copy-back`: the end criterion of S12 on the test Dokploy (ADR 0029).
// The large database of the trials (`shared-large-pg18`, ADR 0030), given to the member, activated, protected by one
// agent built from the commit. Twice: rows written around a minute, a table created after it; the database restored
// to that minute with `apps/restore-cli`; the copy back checked, its report read (the table created after the minute
// among the objects it removes), then run with the typed confirmation, the agent redeployed with a full backup asked.
// Each time the trial measures the restore and the copy back: their duration, the log the original wrote and the most
// its agent's slot retained, its locks, the agent's lag and the log it kept, what it uploaded and how fast, the disk
// used. After the second, a restore to a later minute holds what the copy back brought back and what came after.
// The large database is kept, deactivated, its settings removed; every other service and object of the run is put
// away. The trial runs in one slot of the test Dokploy, or in two (`PITRUS_COPY_BACK_PART`, `copyBackPart`): the
// first round alone, then the second round and the restore to a later minute, each part activating the database and
// putting everything away on its own.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  deactivatePlan,
  type FullBackupPace,
  latestFullBackup,
  procedureId,
  type ResourceName,
  restoredName,
} from "@pitrus/core";
import { DEFAULT_SLOT } from "@pitrus/engine-postgres";
import { expect, it } from "vitest";

import { type LiveClient, memberClient, ownerClient, readTestAccess } from "../src/access.js";
import { testBucket, stepBucketPrefix } from "../src/bucket.js";
import { type ComposeService, containerLogs, containers, deleteCompose, deployCompose } from "../src/compose.js";
import {
  checkCopyBack,
  copyBack,
  copyBackPart,
  parseSamples,
  samplerCompose,
  secondsBetween,
  summarizeSamples,
} from "../src/copy-back.js";
import { wipeAndRemove } from "../src/databases.js";
import { record, servicesOf, sleep, testEnvironment, text, waitFor } from "../src/dokploy.js";
import { AGENT_IMAGE, buildImage } from "../src/image.js";
import {
  dataVolume,
  ensureLargeDatabase,
  gigabytes,
  LARGE_DATABASE_NAME,
  LARGE_DATABASE_VERSION,
} from "../src/large-database.js";
import { Receiver } from "../src/receiver.js";
import { parseSpaceReport, spaceProbeCompose } from "../src/space.js";
import { stepPrefix, stepWord } from "../src/step.js";
import { AgentTrial, type TrialDatabase } from "../src/trial.js";
import { putAway } from "./scenario.js";

/** The development tool, built by the script that runs this trial. */
const RESTORE_CLI = fileURLToPath(new URL("../../restore-cli/dist/main.js", import.meta.url));

/** How long the agent may take to upload a full backup of the large database, or what a copy back wrote. */
const CATCH_UP_MS = 3 * 3_600_000;

/**
 * The lines of a measure's logs read: the most Dokploy gives (`compose.readLogs` refuses more). The sampler writes one
 * every 5 s and the probe about one every 10 s: hours of a part.
 */
const MEASURE_LOG_LINES = 10_000;

/** The most log the agent holds waiting for its uploads: its outbox, 64 segments of 16 MiB (apps/agent). */
const AGENT_QUEUE_BYTES = 64 * 16 * 1024 ** 2;

const minuteText = (date: Date): string => `${date.toISOString().slice(0, 16)}Z`;

/** The pace of the latest full backup of a database, from its chains' indexes: what the agent itself measured. */
async function paceOf(trial: AgentTrial, database: TrialDatabase): Promise<FullBackupPace | undefined> {
  try {
    return latestFullBackup(await trial.chains(database));
  } catch (error) {
    console.log(`The chains cannot be read: ${error instanceof Error ? error.message : "?"}`);
    return undefined;
  }
}

function paceText(pace: FullBackupPace | undefined): string {
  return pace === undefined
    ? "unknown"
    : `sent ${gigabytes(pace.bytes)} in ${String(Math.round(pace.seconds))} s (${rate(pace.bytes, pace.seconds)})`;
}

/** The lowest and highest disk use of samples, unknown without any. */
function diskRange(samples: readonly { readonly usedBytes: number }[]): string {
  if (samples.length === 0) return "unknown";
  const used = samples.map((sample) => sample.usedBytes);
  return `${gigabytes(Math.min(...used))} to ${gigabytes(Math.max(...used))}`;
}
const seconds = (from: Date, to: Date): number => Math.round((to.getTime() - from.getTime()) / 1000);
const rate = (bytes: number, secondsTaken: number): string =>
  secondsTaken <= 0 ? "n/a" : `${(bytes / secondsTaken / 1e6).toFixed(1)} MB/s`;

/** Writes, then again once a minute has passed: the minute between the two writes, by the server. */
async function aroundMinute(trial: AgentTrial, database: TrialDatabase, name: string): Promise<Date> {
  const before = await trial.write([database], `${name}-before`);
  const latest = before.get(database.version)?.getTime() ?? Date.now();
  const target = new Date(Math.floor(latest / 60_000) * 60_000 + 60_000);
  for (let attempt = 0; ; attempt++) {
    await sleep(Math.max(target.getTime() - Date.now(), 0) + 5_000);
    const after = await trial.write([database], `${name}-after${String(attempt)}`);
    if ((after.get(database.version)?.getTime() ?? 0) > target.getTime()) return target;
    if (attempt >= 3) throw new Error("The database's clock does not pass the minute.");
  }
}

/** Waits until the database's restore window reaches its last write: the agent uploaded everything before it. */
async function reached(trial: AgentTrial, database: TrialDatabase, writes: Map<number, Date>, what: string) {
  const change = writes.get(database.version)?.getTime() ?? Date.now();
  await waitFor(
    `${what}: the window of ${database.details.name} to reach its last write`,
    async () => {
      const last = (await trial.window(database)).ranges.at(-1);
      return last !== undefined && last.end.getTime() >= change - 1 ? true : undefined;
    },
    { timeoutMs: CATCH_UP_MS, everyMs: 20_000 },
  );
}

/** What a run of the restore tool gave. */
interface Run {
  readonly code: number | null;
  readonly lines: readonly string[];
  readonly jobLogs: readonly string[];
}

/** Runs the restore tool, its secrets in its environment, never in its arguments. */
async function runTool(trial: AgentTrial, args: readonly string[]): Promise<Run> {
  const folder = await mkdtemp(join(tmpdir(), "pitrus-copy-back-"));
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

/** A restored copy, as the member reads it, with its service's identifier. */
async function copyOf(trial: AgentTrial, owner: LiveClient, original: TrialDatabase, name: ResourceName) {
  const summary = (await trial.session.listDatabases()).find((item) => item.name === name);
  const details = summary === undefined ? undefined : await trial.session.readDatabase({ ref: summary.ref });
  const service = (await servicesOf(owner, trial.environmentId, "postgres")).find((item) => item.name === name);
  if (details === undefined || service === undefined) return undefined;
  return { database: { ...original, details }, postgresId: text(service, "postgresId") };
}

/** The size of every object of the run's folder of the bucket. */
async function objectSizes(trial: AgentTrial): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  for await (const key of trial.storage.list("")) {
    sizes.set(key, (await trial.storage.stat(key))?.size ?? 0);
  }
  return sizes;
}

/** Follows the agent's state while a copy back runs: the most log it kept and the longest lag it reported. */
function watchAgent(trial: AgentTrial, database: TrialDatabase) {
  const control = { stopped: false };
  const most = { retainedBytes: 0, lagSeconds: 0 };
  const done = (async () => {
    while (!control.stopped) {
      const state = await trial.agentState(trial.agent).catch(() => undefined);
      const mine = state?.databases.find((item) => item.database === database.id);
      most.retainedBytes = Math.max(most.retainedBytes, mine?.retainedLogBytes ?? 0);
      most.lagSeconds = Math.max(most.lagSeconds, mine?.uploadLagSeconds ?? 0);
      await sleep(15_000);
    }
  })();
  return {
    stop: async () => {
      control.stopped = true;
      await done;
      return most;
    },
  };
}

/** The rows of a database: those committed before a minute, all of them, and whether a table is there. */
async function rowsOf(trial: AgentTrial, database: TrialDatabase, target: Date, table: string, name: string) {
  const answer = await trial.sql(
    [database],
    `SELECT count(*) FILTER (WHERE at < '${target.toISOString()}'), count(*), to_regclass('${table}') IS NOT NULL FROM rows`,
    name,
  );
  // The query's job prints nothing of a query that failed, the database unreachable or the table missing.
  const text = (answer.get(database.version) ?? "").trim();
  const [before = "", all = "", present = ""] = text.split("|");
  return { answered: text !== "", before: Number(before), all: Number(all), present: present === "t" };
}

/**
 * Prints what a run of the restore tool said, its jobs' logs among it, as the tool masked them with the chain keys it
 * opened, then with the trial's own secrets: the evidence of a restore that went wrong. The file of its jobs' logs,
 * which the tool writes unmasked, is only searched for secrets.
 */
function printRun(trial: AgentTrial, what: string, run: Run): void {
  console.log(`${what}: the restore tool exited with ${String(run.code)}; its last lines:`);
  for (const line of trial.search.masked(run.lines.slice(-400))) console.log(`  ${line}`);
}

/** A count's text for a measure: its number, or that the database did not answer. */
function counted(rows: { readonly answered: boolean }, value: number): string {
  return rows.answered ? String(value) : "no answer";
}

it(
  "copies a restored copy back into the large database, measuring it, and restores to a later minute",
  { timeout: 10 * 3_600_000 },
  async () => {
    const prefix = stepPrefix();
    const access = readTestAccess();
    const owner = ownerClient(access);
    const member = memberClient(access);
    const environmentId = await testEnvironment(member);
    // Its names and its folder of the bucket are the step's: the default prefix belongs to another step.
    if (process.env.PITRUS_LIVE_PREFIX === undefined) {
      throw new Error("Give PITRUS_LIVE_PREFIX, s12- for the copy back: the default prefix is another step's.");
    }
    const run = randomBytes(2).toString("hex");
    const part = copyBackPart(process.env);
    console.log(
      `Part ${part.name}: rounds ${part.rounds.join(" and ")}${part.final ? ", then a restore to a later minute" : ""}`,
    );
    const printedByTool: string[] = [];
    // The logs of the restore's jobs, as the tool wrote them unmasked: searched for secrets, never printed.
    const jobLogs: string[] = [];
    // Each measure is printed as soon as it is taken, so that a later failure keeps it, and again at the end.
    const report: string[] = [];
    const measured = (line: string): void => {
      report.push(line);
      console.log(line);
    };

    const postgresId = await ensureLargeDatabase(owner, member, environmentId);
    const large = record(await owner.get("postgres.one", { postgresId }), "database");
    const built = await buildImage(access, member, environmentId, AGENT_IMAGE, process.env.PITRUS_COMMIT);
    console.log(`Image ${built.image}, commit ${built.revision}`);
    const receiver = await Receiver.deploy(member, environmentId, built.image, `${prefix}receiver`);
    const trial = await AgentTrial.start({
      access,
      member,
      environmentId,
      image: built.image,
      bucket: testBucket(access),
      prefix: `${stepBucketPrefix(stepWord(prefix))}run-${run}/`,
      receiver,
      step: stepWord(prefix),
    });
    const scenario = { prefix, owner, member, receiver, trial };
    const measures: ComposeService[] = [];
    let database: TrialDatabase | undefined;
    try {
      database = await trial.addDatabase(LARGE_DATABASE_NAME, LARGE_DATABASE_VERSION, postgresId);
      const original = database;
      trial.log("Installing the agent, then activating the large database");
      await trial.install();
      const activated = new Date();
      await trial.activate(original);
      await reached(trial, original, await trial.write([original], `${prefix}sql-first`), "activation");
      measured(
        `Activation and first full backup of ${LARGE_DATABASE_NAME}: ${String(seconds(activated, new Date()))} s; ` +
          `the full backup itself ${paceText(await paceOf(trial, original))}`,
      );

      // The measures, for the whole run: the original's log, slot, locks and clients; the disk of the volumes. The
      // sampler connects as the agent's role, to the database postgres, as the agent does: the copy back does not count
      // it among the clients it waits for.
      measures.push(
        await deployCompose(member, {
          environmentId,
          name: `${prefix}sampler`,
          description: "Pitrus S12: samples the log, the slot and the locks of the large database, deleted after",
          composeFile: samplerCompose({
            image: text(large, "dockerImage"),
            host: original.details.host,
            account: "pitrus",
            database: "postgres",
            slot: DEFAULT_SLOT,
            everySeconds: 5,
          }),
          env: `PGPASSWORD=${JSON.stringify(original.replication.reveal())}`,
        }),
      );
      measures.push(
        await deployCompose(member, {
          environmentId,
          name: `${prefix}probe`,
          description: "Pitrus S12: samples the disk of the server's volumes, deleted after",
          composeFile: spaceProbeCompose({
            image: text(large, "dockerImage"),
            volumes: [{ label: "large", volume: dataVolume(large) }],
            everySeconds: 10,
            volumeEverySeconds: 300,
          }),
        }),
      );
      const [sampler, probe] = measures;
      if (sampler === undefined || probe === undefined) throw new Error("The measures are not deployed.");
      // A measure that cannot be read is reported as unknown: it never stops the trial.
      const logsOf = async (service: ComposeService, container: string): Promise<string[]> => {
        try {
          const found = (await containers(member, service)).get(container);
          return found === undefined ? [] : await containerLogs(member, service, found, MEASURE_LOG_LINES);
        } catch (error) {
          console.log(`The logs of ${container} cannot be read: ${error instanceof Error ? error.message : "?"}`);
          return [];
        }
      };

      let lastTarget = new Date(0);
      for (const round of part.rounds) {
        // Named after the run: the large database is kept between runs, and a run cut short leaves its table.
        const later = `public.pitrus_later_${run}_${String(round)}`;
        const target = await aroundMinute(trial, original, `${prefix}sql-round${String(round)}`);
        await trial.sql([original], `CREATE TABLE ${later} (id integer)`, `${prefix}sql-later${String(round)}`);
        await reached(
          trial,
          original,
          await trial.write([original], `${prefix}sql-round${String(round)}-last`),
          `round ${String(round)}`,
        );

        // The restore to the minute, with the tool.
        const restoreId = procedureId(`${trial.step}r${run}${String(round)}`);
        const restoreStart = new Date();
        const restored = await runTool(trial, [
          "--database",
          original.details.name,
          "--repository-database",
          original.id,
          "--target",
          minuteText(target),
          "--id",
          restoreId,
          "--agent-image",
          trial.image,
        ]);
        const restoreEnd = new Date();
        printedByTool.push(...restored.lines);
        jobLogs.push(...restored.jobLogs);
        const copy = await copyOf(trial, owner, original, restoredName(restoreId));
        if (restored.code !== 0 || copy === undefined) {
          printRun(trial, `The restore of round ${String(round)}`, restored);
          throw new Error(
            `The restore of round ${String(round)} failed:\n${trial.search.masked(restored.lines.slice(-40)).join("\n")}`,
          );
        }
        try {
          const expected = await rowsOf(trial, original, target, later, `${prefix}sql-expected${String(round)}`);
          const inCopy = await rowsOf(trial, copy.database, target, later, `${prefix}sql-copy${String(round)}`);
          expect.soft(expected.answered, `the original answers its count of round ${String(round)}`).toBe(true);
          expect.soft(inCopy.answered, `the copy of round ${String(round)} answers its count`).toBe(true);
          expect.soft(inCopy.all, `the rows of the copy of round ${String(round)}`).toBe(expected.before);
          expect.soft(inCopy.present, `the table created after the minute, in the copy`).toBe(false);
          if (!inCopy.answered || inCopy.all !== expected.before || inCopy.present) {
            printRun(trial, `The restore of round ${String(round)}`, restored);
          }
          const restoreSamples = parseSpaceReport(await logsOf(probe, "probe")).disk.filter(
            (sample) => sample.at >= restoreStart && sample.at <= restoreEnd,
          );
          measured(
            `Round ${String(round)}, restore to ${minuteText(target)}: ${String(seconds(restoreStart, restoreEnd))} s; ` +
              `disk used ${diskRange(restoreSamples)}`,
          );

          // The check, then the copy back as it found it.
          const copyBackTrial = {
            trial,
            original,
            restored: { name: restoredName(restoreId), host: copy.database.details.host },
            target,
          };
          const checkStart = new Date();
          const check = await checkCopyBack(copyBackTrial, procedureId(`${trial.step}c${run}${String(round)}`));
          const names = check.removed.map((object) => `${object.kind} ${object.name}`);
          expect.soft(names, "the objects the copy back removes").toContain(`table ${later}`);
          measured(
            `Round ${String(round)}, check: ${String(seconds(checkStart, new Date()))} s; ` +
              `${String(check.removedCount)} object(s) removed (${names.slice(0, 5).join(", ")}); ` +
              `databases ${check.databases.map((d) => `${d.name} ${gigabytes(d.restoredBytes)}`).join(", ")}; ` +
              `space free ${gigabytes(check.space.freeBytes ?? 0)}, needed ${gigabytes(check.space.neededBytes)}; ` +
              `locks needed ${String(check.locks.needed)} of ${String(check.locks.available)}; ` +
              `log bound ${check.logBoundBytes === undefined ? "none" : gigabytes(check.logBoundBytes)}; ` +
              `sessions ${String(check.sessions.length)}`,
          );
          const objectsBefore = await objectSizes(trial);
          const agent = watchAgent(trial, original);
          const copyStart = new Date();
          const pace = await paceOf(trial, original);
          const events = await copyBack(
            copyBackTrial,
            procedureId(`${trial.step}b${run}${String(round)}`),
            check,
            pace,
            AGENT_QUEUE_BYTES,
          );
          const copyEnd = new Date();
          await reached(
            trial,
            original,
            await trial.write([original], `${prefix}sql-round${String(round)}-copied`),
            `after the copy back of round ${String(round)}`,
          );
          const caughtUp = new Date();
          const agentMost = await agent.stop();
          const objectsAfter = await objectSizes(trial);
          let uploaded = 0;
          for (const [key, size] of objectsAfter) if (!objectsBefore.has(key)) uploaded += size;
          const samples = summarizeSamples(parseSamples(await logsOf(sampler, "sampler")), copyStart, caughtUp);
          const disk = parseSpaceReport(await logsOf(probe, "probe")).disk.filter(
            (sample) => sample.at >= copyStart && sample.at <= caughtUp,
          );
          const after = await rowsOf(trial, original, target, later, `${prefix}sql-after${String(round)}`);
          expect.soft(after.answered, `the original answers its count after the copy back`).toBe(true);
          expect.soft(after.present, `the table created after the minute, after the copy back`).toBe(false);
          expect.soft(after.before, `the rows before the minute, after the copy back`).toBe(expected.before);
          measured(
            `Round ${String(round)}, copy back: ${String(seconds(copyStart, copyEnd))} s in all, the copy job ` +
              `${String(secondsBetween(events, "stop-applications", "copy") ?? Number.NaN)} s; ` +
              `log written ${gigabytes(samples.logWrittenBytes)}, the most the slot retained ` +
              `${gigabytes(samples.maxRetainedBytes)}, locks at most ${String(samples.maxLocks)}, ` +
              `${String(samples.unanswered)} sample(s) unanswered; the agent kept at most ` +
              `${gigabytes(agentMost.retainedBytes)}, lag at most ${String(agentMost.lagSeconds)} s; caught up ` +
              `${String(seconds(copyEnd, caughtUp))} s after the copy; uploaded ${gigabytes(uploaded)} in ` +
              `${String(seconds(copyStart, caughtUp))} s (${rate(uploaded, seconds(copyStart, caughtUp))}); disk used ` +
              `${diskRange(disk)}; the full backup after it ${paceText(await paceOf(trial, original))}`,
          );
          lastTarget = target;
        } finally {
          await wipeAndRemove(owner, copy.postgresId, `${restoredName(restoreId)}--wipe`);
        }
      }

      // A restore to a later minute: what the last copy back brought back, and what came after it.
      if (part.final) {
        const target = await aroundMinute(trial, original, `${prefix}sql-final`);
        await reached(trial, original, await trial.write([original], `${prefix}sql-final-last`), "the last restore");
        const finalId = procedureId(`${trial.step}r${run}f`);
        const finalStart = new Date();
        const final = await runTool(trial, [
          "--database",
          original.details.name,
          "--repository-database",
          original.id,
          "--target",
          minuteText(target),
          "--id",
          finalId,
          "--agent-image",
          trial.image,
        ]);
        jobLogs.push(...final.jobLogs);
        const finalCopy = await copyOf(trial, owner, original, restoredName(finalId));
        expect.soft(final.code, "the restore to a later minute").toBe(0);
        if (final.code !== 0 || finalCopy === undefined) printRun(trial, "The restore to a later minute", final);
        if (finalCopy !== undefined) {
          try {
            const expected = await rowsOf(
              trial,
              original,
              target,
              `public.pitrus_later_${run}_${String(part.rounds.at(-1) ?? 2)}`,
              `${prefix}sql-final-expected`,
            );
            const inCopy = await rowsOf(
              trial,
              finalCopy.database,
              target,
              `public.pitrus_later_${run}_${String(part.rounds.at(-1) ?? 2)}`,
              `${prefix}sql-final-copy`,
            );
            expect.soft(expected.answered, "the original answers its count of the later minute").toBe(true);
            expect.soft(inCopy.answered, "the restore to a later minute answers its count").toBe(true);
            expect.soft(inCopy.all, "the rows of the restore to a later minute").toBe(expected.before);
            if (final.code === 0 && (!inCopy.answered || inCopy.all !== expected.before)) {
              printRun(trial, "The restore to a later minute", final);
            }
            expect.soft(target.getTime()).toBeGreaterThan(lastTarget.getTime());
            measured(
              `Restore to a later minute (${minuteText(target)}): ${String(seconds(finalStart, new Date()))} s, ` +
                `${counted(inCopy, inCopy.all)} rows, ${counted(expected, expected.before)} expected`,
            );
          } finally {
            await wipeAndRemove(owner, finalCopy.postgresId, `${restoredName(finalId)}--wipe`);
          }
        }
        printedByTool.push(...final.lines);
      }
      // The repository verifies whole, every object downloaded and its digest checked: once, at the end of the part.
      const verifyStart = new Date();
      const verified = await trial.verify();
      measured(
        `Repository verified whole: ${String(verified.issues.length)} issue(s), ` +
          `${String(seconds(verifyStart, new Date()))} s`,
      );
      expect.soft(verified.issues, "the repository's issues").toEqual([]);
    } finally {
      for (const service of measures) await deleteCompose(member, service).catch(() => undefined);
      // The large database is kept, deactivated, its settings removed.
      if (database !== undefined && trial.activated.has(database.id)) {
        database.abandoned = true;
        const tracked = trial.databases.filter((item) => trial.activated.has(item.id));
        await trial
          .run(
            deactivatePlan({
              id: procedureId(`${trial.step}deactivate${run}`),
              engine: trial.engine,
              version: String(database.version),
              database: database.details,
              databaseId: database.id,
              replication: { account: "pitrus", password: database.replication },
              channel: "arguments",
              agentImage: trial.image,
              agent: { id: trial.agent, definition: trial.definition(tracked) },
              removeSettings: true,
            }),
          )
          .catch((error: unknown) => {
            console.log(`The large database could not be deactivated: ${(error as Error).message}`);
          });
      }
      await putAway(scenario);
      // Searched even after a failure, which is what prints the most.
      const leaks = trial.search.leaks("the trial's lines", [...trial.printed, ...printedByTool]);
      expect.soft(leaks, "secrets in what the trial printed").toEqual([]);
      expect.soft(trial.search.leaks("the jobs' logs", jobLogs), "secrets in the jobs' logs").toEqual([]);
      console.log(`\n${report.join("\n")}`);
    }
  },
);

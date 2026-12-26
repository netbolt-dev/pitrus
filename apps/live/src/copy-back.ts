// The copy back on the test Dokploy (docs/adr/0029), as the product will run it: the check, its report read before its
// job is deleted, then the copy with the typed confirmation, through the core's plans and the Dokploy adapter with the
// member's key. And what the trial measures meanwhile: a sampler that reads, every few seconds, the log the original
// writes and the part its agent's slot retains, its locks and its client sessions.

import {
  type Applicable,
  type CopyBackCheck,
  COPY_BACK_CHECK_LOG_LINES,
  COPY_BACK_CHECK_TASK,
  copyBackCheckJobName,
  copyBackCheckPlan,
  copyBackPlan,
  type DatabaseDetails,
  type DatabaseHandle,
  type DatabaseRef,
  type DatabaseSummary,
  type PlatformRelease,
  type ServerSummary,
  type FullBackupPace,
  type JobReport,
  type Observation,
  type OwnImageUpdate,
  type Plan,
  type PlatformSession,
  type PlatformStep,
  type ProcedureEvent,
  type ProcedureId,
  type ProcedureProgress,
  type ProcedureResult,
  type RenameOutcome,
  type ResourceName,
  runProcedure,
  type StepOutcome,
} from "@pitrus/core";

import { sleep } from "./dokploy.js";
import type { AgentTrial, TrialDatabase } from "./trial.js";

/** The marker of the lines the sampler prints. */
export const SAMPLE_MARKER = "pitrus-sample";

/** What a sampler service is made of. */
export interface Sampler {
  /** An image with `psql`: the database's own. */
  readonly image: string;
  readonly host: string;
  readonly account: string;
  readonly database: string;
  /** The agent's replication slot, whose retained log the sampler reads. */
  readonly slot: string;
  readonly everySeconds: number;
}

const NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/u;

/**
 * The compose file of a sampler: a loop that prints, every few seconds,
 * `pitrus-sample <epoch seconds> <log written, bytes> <retained by the slot, bytes or -1> <locks> <clients>`; a sample
 * the database does not answer is printed with `-` in place of its numbers. The password comes from the service's
 * environment in Dokploy (`PGPASSWORD`).
 */
export function samplerCompose(sampler: Sampler): string {
  for (const name of [sampler.host, sampler.account, sampler.database, sampler.slot]) {
    if (!NAME.test(name)) throw new Error(`"${name}" is not a name the sampler takes.`);
  }
  if (!Number.isInteger(sampler.everySeconds) || sampler.everySeconds < 1) {
    throw new Error("The sampler samples every whole number of seconds, one at least.");
  }
  const sql =
    "SELECT pg_catalog.pg_current_wal_lsn() - '0/0', " +
    `COALESCE((SELECT pg_catalog.pg_current_wal_lsn() - restart_lsn FROM pg_catalog.pg_replication_slots WHERE slot_name = '${sampler.slot}'), -1), ` +
    "(SELECT pg_catalog.count(*) FROM pg_catalog.pg_locks), " +
    "(SELECT pg_catalog.count(*) FROM pg_catalog.pg_stat_activity WHERE backend_type = 'client backend')";
  const script = [
    "while :; do",
    `  now=$(date +%s)`,
    `  if line=$(psql -X -q -At -F ' ' -h ${sampler.host} -U ${sampler.account} -d ${sampler.database} -c "${sql}" 2>/dev/null); then`,
    `    echo "${SAMPLE_MARKER} $now $line"`,
    "  else",
    `    echo "${SAMPLE_MARKER} $now - - - -"`,
    "  fi",
    `  sleep ${String(sampler.everySeconds)}`,
    "done",
    "",
  ].join("\n");
  return [
    "services:",
    "  sampler:",
    `    image: ${JSON.stringify(sampler.image)}`,
    '    restart: "no"',
    "    environment:",
    '      PGPASSWORD: "${PGPASSWORD}"',
    "      PGAPPNAME: pitrus-sampler",
    "      PGCONNECT_TIMEOUT: 5",
    `    entrypoint: ["sh", "-c", ${JSON.stringify(script).replaceAll("$", "$$$$")}]`,
    "    networks: [dokploy-network]",
    "networks:",
    "  dokploy-network:",
    "    external: true",
    "",
  ].join("\n");
}

/** A sample of the original: undefined numbers when it did not answer. */
export interface Sample {
  readonly at: Date;
  readonly logBytes?: number;
  /** What the agent's slot retains, undefined when there is no slot. */
  readonly retainedBytes?: number;
  readonly locks?: number;
  readonly clients?: number;
}

/** Reads the samples a sampler printed, in order. */
export function parseSamples(lines: readonly string[]): Sample[] {
  const samples: Sample[] = [];
  for (const line of lines) {
    const match = new RegExp(`^${SAMPLE_MARKER} (\\d+) (\\S+) (\\S+) (\\S+) (\\S+)$`, "u").exec(line.trim());
    if (match === null) continue;
    const [, at = "0", log = "-", retained = "-", locks = "-", clients = "-"] = match;
    const number = (value: string): number | undefined => (/^-?\d+$/u.test(value) ? Number(value) : undefined);
    const sample: { -readonly [K in keyof Sample]: Sample[K] } = { at: new Date(Number(at) * 1000) };
    const logBytes = number(log);
    const retainedBytes = number(retained);
    const lockCount = number(locks);
    const clientCount = number(clients);
    if (logBytes !== undefined) sample.logBytes = logBytes;
    if (retainedBytes !== undefined && retainedBytes >= 0) sample.retainedBytes = retainedBytes;
    if (lockCount !== undefined) sample.locks = lockCount;
    if (clientCount !== undefined) sample.clients = clientCount;
    samples.push(sample);
  }
  return samples;
}

/** What the samples of a span of time say: the log written, the most the slot retained, the most locks. */
export interface SampleSummary {
  readonly logWrittenBytes: number;
  readonly maxRetainedBytes: number;
  readonly maxLocks: number;
  /** Samples the original did not answer. */
  readonly unanswered: number;
}

/** Sums up the samples taken between two times. */
export function summarizeSamples(samples: readonly Sample[], from: Date, to: Date): SampleSummary {
  const within = samples.filter((sample) => sample.at >= from && sample.at <= to);
  const logs = within.flatMap((sample) => (sample.logBytes === undefined ? [] : [sample.logBytes]));
  return {
    logWrittenBytes: logs.length < 2 ? 0 : Math.max(...logs) - Math.min(...logs),
    maxRetainedBytes: Math.max(0, ...within.map((sample) => sample.retainedBytes ?? 0)),
    maxLocks: Math.max(0, ...within.map((sample) => sample.locks ?? 0)),
    unanswered: within.filter((sample) => sample.logBytes === undefined).length,
  };
}

/**
 * A platform session that reads the logs of one task of a job before it deletes that job: the check of a copy back
 * prints its report, then its plan deletes its job.
 */
export class ReadingSession implements PlatformSession {
  lines: readonly string[] | undefined;

  constructor(
    private readonly session: PlatformSession,
    private readonly job: ResourceName,
    private readonly task: string,
    private readonly linesToRead = 5000,
  ) {}

  listDatabases(): Promise<readonly DatabaseSummary[]> {
    return this.session.listDatabases();
  }

  release(): Promise<PlatformRelease> {
    return this.session.release();
  }

  listServers(): Promise<readonly ServerSummary[]> {
    return this.session.listServers();
  }

  readDatabase(database: DatabaseHandle): Promise<DatabaseDetails | undefined> {
    return this.session.readDatabase(database);
  }

  renameDatabase(database: DatabaseRef, name: string): Promise<RenameOutcome> {
    return this.session.renameDatabase(database, name);
  }

  updateOwnImage(container: string, image: string): Promise<OwnImageUpdate> {
    return this.session.updateOwnImage(container, image);
  }

  readDatabaseLogs(database: DatabaseHandle, lines: number): Promise<readonly string[]> {
    return this.session.readDatabaseLogs(database, lines);
  }

  readJob(name: ResourceName): Promise<JobReport | undefined> {
    return this.session.readJob(name);
  }

  readJobLogs(name: ResourceName, task: string, lines: number): Promise<readonly string[]> {
    return this.session.readJobLogs(name, task, lines);
  }

  observe(step: PlatformStep, created?: readonly string[]): Promise<Observation> {
    return this.session.observe(step, created);
  }

  async apply(
    step: PlatformStep,
    observed: Applicable,
    onCreated?: (resource: string) => Promise<void>,
  ): Promise<StepOutcome> {
    if (step.kind === "delete-job" && step.name === this.job && this.lines === undefined) {
      this.lines = await this.session.readJobLogs(this.job, this.task, this.linesToRead);
    }
    return this.session.apply(step, observed, onCreated);
  }
}

class MemoryProgress {
  #progress: ProcedureProgress | undefined;
  read(): Promise<ProcedureProgress | undefined> {
    return Promise.resolve(this.#progress);
  }
  write(progress: ProcedureProgress): Promise<void> {
    this.#progress = progress;
    return Promise.resolve();
  }
}

/** An event of a procedure, and when the trial saw it. */
export interface TimedEvent {
  readonly step: string;
  readonly event: ProcedureEvent["event"];
  readonly at: Date;
}

/** The seconds between the last events of two steps of a procedure; undefined if either has none. */
export function secondsBetween(events: readonly TimedEvent[], from: string, to: string): number | undefined {
  const last = (step: string): Date | undefined => events.findLast((event) => event.step === step)?.at;
  const start = last(from);
  const end = last(to);
  return start === undefined || end === undefined ? undefined : (end.getTime() - start.getTime()) / 1000;
}

/**
 * Runs a plan to its end with the member's key, the confirmation typed, its notices accepted, and the person's steps
 * done at once: the trial has no application to stop. Returns its events, each with when the trial saw it.
 */
export async function runConfirmed(
  trial: AgentTrial,
  plan: Plan,
  session: PlatformSession = trial.session,
  timeoutMs = 4 * 3_600_000,
): Promise<TimedEvent[]> {
  const events: TimedEvent[] = [];
  const progress = new MemoryProgress();
  const started = Date.now();
  for (;;) {
    const result: ProcedureResult = await runProcedure(plan, {
      access: { mode: "key", session },
      person: {
        act: () => Promise.resolve(),
        apply: () => Promise.reject(new Error("The trial runs with a key, never by hand.")),
        tell: () => Promise.reject(new Error("The trial reads every fact from the platform.")),
      },
      progress,
      storage: trial.storage,
      agentState: (agent) => trial.agentState(agent),
      acknowledged: true,
      ...(plan.confirmation === undefined ? {} : { confirmation: plan.confirmation.expected }),
      onEvent: (event: ProcedureEvent) => {
        events.push({ step: event.step, event: event.event, at: new Date() });
        trial.log(
          `  ${plan.procedure} ${plan.id}: ${event.step} ${event.event}${event.detail === undefined ? "" : ` (${event.detail})`}`,
        );
      },
    });
    if (result.state === "finished") break;
    if (result.state === "blocked") {
      throw new Error(`The procedure ${plan.procedure} ${plan.id} is blocked at ${result.step}: ${result.reason}`);
    }
    if (result.state === "unconfirmed") {
      throw new Error(`The procedure ${plan.procedure} ${plan.id} is not confirmed.`);
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error(`The procedure ${plan.procedure} ${plan.id} still waits at ${result.step}.`);
    }
    await sleep(15_000);
  }
  return events;
}

/** What a copy back of a restored copy into a database of the trial takes. */
export interface CopyBackTrial {
  readonly trial: AgentTrial;
  readonly original: TrialDatabase;
  /** The restored copy, by its name and host on the platform. */
  readonly restored: { readonly name: ResourceName; readonly host: string };
  readonly target: Date;
}

/** Checks a copy back: its plan run to its end, the report read before its job is deleted. */
export async function checkCopyBack(copy: CopyBackTrial, id: ProcedureId): Promise<CopyBackCheck> {
  const { trial, original } = copy;
  const session = new ReadingSession(
    trial.session,
    copyBackCheckJobName(id),
    COPY_BACK_CHECK_TASK,
    COPY_BACK_CHECK_LOG_LINES,
  );
  await runConfirmed(
    trial,
    copyBackCheckPlan({
      id,
      engine: trial.engine,
      version: String(original.version),
      original: original.details,
      restored: copy.restored,
      agentImage: trial.image,
    }),
    session,
  );
  if (session.lines === undefined) throw new Error("The check's logs were not read before its job was deleted.");
  const leaks = trial.search.leaks("the logs of the check of the copy back", session.lines);
  if (leaks.length > 0) throw new Error(leaks.join("\n"));
  return trial.engine.readCopyBackCheck(session.lines);
}

/**
 * Copies back, as the check found it: the agent redeployed after with a full backup asked of the original, which then
 * starts a new chain. Returns the events of its procedure.
 */
export async function copyBack(
  copy: CopyBackTrial,
  id: ProcedureId,
  check: CopyBackCheck,
  pace?: FullBackupPace,
  agentQueueBytes?: number,
): Promise<TimedEvent[]> {
  const { trial, original } = copy;
  original.fullBackupRequest = `copy-back-${id}`;
  const tracked = trial.databases.filter((database) => trial.activated.has(database.id));
  const plan = copyBackPlan({
    id,
    engine: trial.engine,
    version: String(original.version),
    original: original.details,
    restored: copy.restored,
    target: copy.target,
    agentImage: trial.image,
    agent: { id: trial.agent, definition: trial.definition(tracked) },
    check,
    ...(pace === undefined ? {} : { latestFullBackup: pace }),
    ...(agentQueueBytes === undefined ? {} : { agentQueueBytes }),
  });
  const gap = plan.confirmation?.warnings.find((warning) => warning.kind === "protection-gap");
  trial.log(`The confirmation warns of a gap in the protection: ${gap === undefined ? "no" : JSON.stringify(gap)}`);
  return runConfirmed(trial, plan);
}

/** Which part of the trial a run makes: both rounds in one slot, or each in its own. */
export interface CopyBackPart {
  readonly name: "both" | "1" | "2";
  readonly rounds: readonly number[];
  /** Whether the run ends with a restore to a minute after its last copy back. */
  readonly final: boolean;
}

/**
 * The part of the trial `PITRUS_COPY_BACK_PART` names: `1`, the first round alone; `2`, the second round and the
 * restore to a later minute; both by default.
 *
 * @throws If it names another part.
 */
export function copyBackPart(environment: Readonly<Record<string, string | undefined>>): CopyBackPart {
  const name = environment.PITRUS_COPY_BACK_PART ?? "both";
  switch (name) {
    case "both":
      return { name, rounds: [1, 2], final: true };
    case "1":
      return { name, rounds: [1], final: false };
    case "2":
      return { name, rounds: [2], final: true };
    default:
      throw new Error("PITRUS_COPY_BACK_PART is 1, 2 or both.");
  }
}

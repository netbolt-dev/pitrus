// A platform session that keeps the logs of every task of a job before the job is deleted: the restore deletes its
// jobs as it goes, with the summary its last one printed. What it keeps comes from the jobs' containers: it is shown,
// and searched for the trial's secrets, never run.

import {
  type Applicable,
  type DatabaseDetails,
  type DatabaseHandle,
  type DatabaseRef,
  type DatabaseSummary,
  type JobDefinition,
  type JobReport,
  type Observation,
  type OwnImageUpdate,
  type PlatformSession,
  type PlatformStep,
  type RenameOutcome,
  type ResourceName,
  type PlatformRelease,
  type ServerSummary,
  Secret,
  type StepOutcome,
} from "@pitrus/core";

/** The lines of one task of a job, read before the job was deleted. */
export interface KeptLogs {
  readonly job: ResourceName;
  readonly task: string;
  readonly lines: readonly string[];
}

/** How many lines of each task are kept. */
const KEPT_LINES = 2000;

/** A job the session deployed, and the names of the variables of its tasks that hold a secret. */
export interface DeployedJob {
  readonly job: ResourceName;
  readonly secrets: readonly string[];
}

export class KeepingSession implements PlatformSession {
  /** The tasks of each job the session deployed, by job name. */
  readonly #tasks = new Map<ResourceName, readonly string[]>();
  /** The names of the secret variables of each job the session deployed. */
  readonly #secrets = new Map<ResourceName, readonly string[]>();
  readonly kept: KeptLogs[] = [];

  /**
   * The jobs the session deployed and that are still there, as far as it saw, with the names of their secret
   * variables, never their values.
   */
  get deployed(): readonly DeployedJob[] {
    return [...this.#secrets].map(([job, secrets]) => ({ job, secrets }));
  }

  #record(job: JobDefinition): void {
    this.#tasks.set(
      job.name,
      job.tasks.map((task) => task.name),
    );
    const secrets = job.tasks.flatMap((task) =>
      task.variables.filter((variable) => variable.value instanceof Secret).map((variable) => variable.name),
    );
    this.#secrets.set(job.name, [...new Set(secrets)]);
  }

  constructor(private readonly session: PlatformSession) {}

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

  async observe(step: PlatformStep, created?: readonly string[]): Promise<Observation> {
    if (step.kind === "run-job") this.#record(step.job);
    const observed = await this.session.observe(step, created);
    if (step.kind === "delete-job" && observed.state === "done") this.#secrets.delete(step.name);
    return observed;
  }

  async apply(
    step: PlatformStep,
    observed: Applicable,
    onCreated?: (resource: string) => Promise<void>,
  ): Promise<StepOutcome> {
    if (step.kind === "run-job") {
      this.#record(step.job);
    } else if (step.kind === "delete-job") {
      await this.#keep(step.name);
    }
    const outcome = await this.session.apply(step, observed, onCreated);
    // Deleted: the job holds no secret any more.
    if (step.kind === "delete-job") this.#secrets.delete(step.name);
    return outcome;
  }

  /** Reads the logs of a job's tasks, once, before it is deleted. */
  async #keep(job: ResourceName): Promise<void> {
    if (this.kept.some((logs) => logs.job === job)) return;
    const report = await this.session.readJob(job);
    if (report === undefined) return;
    const tasks = this.#tasks.get(job) ?? Object.keys(report.tasks);
    for (const task of tasks) {
      this.kept.push({ job, task, lines: await this.session.readJobLogs(job, task, KEPT_LINES) });
    }
  }
}

// A restore to a minute, as the interface will run it: the repository verified from the master key, the chains of
// the database read from it, the source of the minute chosen, the chain keys it needs opened, then the core's
// procedure carried out through the platform with the member's key. The master private key is held here, which only
// a development tool does: the product opens chain keys in the browser (docs/adr/0007).

import {
  ageStreamEncryption,
  type ChainKey,
  cleanUpProcedure,
  type DatabaseId,
  type DatabaseRef,
  deriveCertificationKey,
  type Engine,
  type ObjectStorage,
  type Person,
  type PlanStep,
  type PlatformSession,
  type PrivateKey,
  type ProcedureEvent,
  type ProcedureId,
  type ProcedureProgress,
  type ProcedureResult,
  type ProgressStore,
  readVerifiedObject,
  restoredName,
  type RestoreSource,
  restoreSource,
  restorePlan,
  restoreWindow,
  runProcedure,
  Secret,
  type StreamEncryption,
  type TaskVariable,
  type TimeRange,
  unsealChainKey,
  verifyRepository,
} from "@pitrus/core";

import { type DeployedJob, KeepingSession, type KeptLogs } from "./keeping-session.js";

/** What a restore takes. */
export interface RestoreOptions {
  /** A session with the platform, opened with the member's key. */
  readonly session: PlatformSession;
  readonly storage: ObjectStorage;
  /** The variables by which the job's download task reaches the repository, its keys as secrets. */
  readonly storageVariables: readonly TaskVariable[];
  readonly masterKey: PrivateKey;
  readonly engine: Engine;
  /** The original on the platform. */
  readonly database: DatabaseRef;
  /** The original's identifier in the repository, as the agent's settings give it. */
  readonly repositoryDatabase: DatabaseId;
  /** The minute to restore to, in UTC. */
  readonly target: Date;
  readonly id: ProcedureId;
  readonly agentImage: string;
  /** The image the copy runs. Default: the original's. */
  readonly image?: string;
  /**
   * What becomes of a restore that stopped before its end. By default its jobs are deleted, their logs read first,
   * since they hold the chain keys and the storage's keys, and the copy stays to be looked at. `clean-up` deletes the
   * copy too; `keep-jobs` keeps the jobs, which the outcome then names with the kinds of secrets they hold.
   */
  readonly onStop?: "delete-jobs" | "clean-up" | "keep-jobs";
  /**
   * Called with each secret the restore learns before it runs anything, the chain keys it opens and the main
   * password, so that what is printed masks them.
   */
  readonly onSecret?: (secret: Secret) => void;
  /** Called with what the restore reads once it is chosen: its chain, its numbers of objects, the chains of its keys. */
  readonly onSource?: (source: SourceSummary) => void;
  readonly now: Date;
  readonly encryption?: StreamEncryption;
  readonly onEvent?: (event: ProcedureEvent) => void;
}

/** What a restore gave. */
export interface RestoreOutcome {
  readonly result: ProcedureResult;
  /** The result of the clean-up, when the restore stopped: of its jobs, or of its jobs and its copy. */
  readonly cleanedUp?: ProcedureResult;
  /** The jobs a restore that stopped left on the platform, as asked, with the names of their secret variables. */
  readonly keptJobs?: readonly DeployedJob[];
  /** The restored copy's name on the platform. */
  readonly copy: string;
  /** The logs of each task of the jobs, read before they were deleted. */
  readonly logs: readonly KeptLogs[];
}

/** The minute is outside what the repository restores. */
export class OutsideWindowError extends Error {
  constructor(readonly ranges: readonly TimeRange[]) {
    super(
      ranges.length === 0
        ? "The repository restores this database to no minute."
        : `The minute is outside the restore window: ${ranges
            .map((range) => `${range.start.toISOString()} to ${range.end.toISOString()}`)
            .join(", ")}.`,
    );
    this.name = "OutsideWindowError";
  }
}

/** A restore that failed, with the logs of its jobs read before they were deleted, and the jobs it left. */
export class RestoreFailedError extends Error {
  constructor(
    message: string,
    readonly logs: readonly KeptLogs[],
    options: { readonly cause: unknown },
    readonly keptJobs: readonly DeployedJob[] = [],
  ) {
    super(message, options);
    this.name = "RestoreFailedError";
  }
}

/** A person who is never asked anything: with the member's key, a restore asks nothing of them. */
const ABSENT_PERSON: Person = {
  act: () => Promise.reject(new Error("The restore asks the person to act, which this tool does not do.")),
  apply: () => Promise.reject(new Error("The restore asks the person to apply a step, which this tool does not do.")),
  tell: () =>
    Promise.reject(new Error("The restore asks the person for facts about a database, which this tool does not do.")),
};

class MemoryProgress implements ProgressStore {
  #progress: ProcedureProgress | undefined;

  read(): Promise<ProcedureProgress | undefined> {
    return Promise.resolve(this.#progress);
  }

  write(progress: ProcedureProgress): Promise<void> {
    this.#progress = progress;
    return Promise.resolve();
  }
}

/**
 * Reads what a restore of the database to the minute needs from the repository: the chains, verified from the master
 * key with their objects' sizes, and the keys of the chains the source reads.
 *
 * @throws {OutsideWindowError} If no usable chain restores to the minute.
 */
export async function readSource(
  options: Pick<
    RestoreOptions,
    "storage" | "masterKey" | "engine" | "repositoryDatabase" | "target" | "now" | "encryption"
  >,
): Promise<{ source: RestoreSource; chainKeys: ChainKey[] }> {
  const encryption = options.encryption ?? ageStreamEncryption;
  const report = await verifyRepository(options.storage, {
    certificationKey: deriveCertificationKey(options.masterKey).verifyingKey,
    master: { key: options.masterKey, encryption },
    // Each object's digest is checked as the job downloads it.
    objects: "size",
  });
  const chains = report.agents
    .flatMap((agent) => agent.chains)
    .filter((chain) => chain.database === options.repositoryDatabase);
  const reading = {
    engine: options.engine,
    now: options.now,
    unusable: new Set(report.issues.map((issue) => issue.key)),
  };
  const source = restoreSource(chains, options.target, reading);
  if (source === undefined) {
    throw new OutsideWindowError(restoreWindow(chains, reading).ranges);
  }
  const chainKeys: ChainKey[] = [];
  for (const needed of source.keys) {
    const sealed = await readVerifiedObject(options.storage, needed.sealedKey);
    const key = await unsealChainKey(encryption, sealed, options.masterKey);
    chainKeys.push({ chain: needed.chain, key: Secret.of(key.reveal()) });
  }
  return { source, chainKeys };
}

/** What a restore reads, without its keys. */
export interface SourceSummary {
  readonly chain: string;
  readonly backups: number;
  readonly segments: number;
  /** The chains whose keys the restore opens, the source's own first. */
  readonly keys: readonly string[];
  /** Whether the last segment it reads is complete, or an upload of the segment the database was writing. */
  readonly lastSegment: "complete" | "current";
}

/** Restores the database next to it, to the minute; cleans up a restore that stopped, if asked. */
export async function restore(options: RestoreOptions): Promise<RestoreOutcome> {
  const original = await options.session.readDatabase({ ref: options.database });
  if (original === undefined) {
    throw new Error("The platform shows no such database to the key.");
  }
  const { source, chainKeys } = await readSource(options);
  for (const chainKey of chainKeys) options.onSecret?.(chainKey.key);
  if (original.mainPassword !== undefined) options.onSecret?.(original.mainPassword);
  options.onSource?.({
    chain: source.chain.chain,
    backups: source.backups.length,
    segments: source.segments.length,
    keys: chainKeys.map((chainKey) => chainKey.chain),
    lastSegment: source.segments.at(-1)?.complete === false ? "current" : "complete",
  });
  const plan = restorePlan({
    id: options.id,
    engine: options.engine,
    // The platform does not report the release a database runs: the restore's first task reads the copy image's own,
    // and refuses another family or an older release than the chains' (docs/adr/0021).
    version: source.chain.engine.version,
    original,
    target: options.target,
    source,
    chainKeys,
    storage: options.storageVariables,
    agentImage: options.agentImage,
    ...(options.image === undefined ? {} : { image: options.image }),
  });
  const session = new KeepingSession(options.session);
  const progress = new MemoryProgress();
  const context = {
    access: { mode: "key", session },
    person: ABSENT_PERSON,
    progress,
    // The restore writes its inputs there, and deletes them at its end (docs/adr/0040).
    storage: options.storage,
    ...(options.onEvent === undefined ? {} : { onEvent: options.onEvent }),
  } as const;
  const onStop = options.onStop ?? "delete-jobs";
  /** What a stopped restore leaves: its jobs deleted, their logs kept first, or the copy too, or nothing. */
  const stopped = async (): Promise<{ cleanedUp?: ProcedureResult; keptJobs?: readonly DeployedJob[] }> => {
    if (onStop === "keep-jobs") return { keptJobs: session.deployed };
    // The jobs are deleted, and the inputs they read with them; the copy stays unless asked.
    const cleanUp =
      onStop === "clean-up"
        ? plan.cleanUp
        : plan.cleanUp.filter((step) => isJobDeletion(step) || step.kind === "storage");
    return { cleanedUp: await cleanUpProcedure({ ...plan, cleanUp }, context) };
  };
  let result: ProcedureResult;
  try {
    result = await runProcedure(plan, context);
  } catch (error) {
    const left = await stopped();
    const message =
      left.cleanedUp === undefined
        ? "The restore failed."
        : `The restore failed; ${onStop === "clean-up" ? "its jobs and copy" : "its jobs"} were deleted (${left.cleanedUp.state}).`;
    throw new RestoreFailedError(message, session.kept, { cause: error }, left.keptJobs);
  }
  const outcome = { result, copy: restoredName(options.id), logs: session.kept };
  if (result.state !== "finished") {
    return { ...outcome, ...(await stopped()) };
  }
  return outcome;
}

/** Whether a step of a clean-up deletes a job. */
function isJobDeletion(step: PlanStep): boolean {
  return step.kind === "platform" && "kind" in step.platform && step.platform.kind === "delete-job";
}

// Restoring next to the original (architecture, sections 3.3 and 4.2): a copy created under its name, with the
// original's image, user, password and running settings, but a start-up the engine derives from the original's, its
// settings that run commands neutralized; a restore job, whose tasks on the agent image download the chain chosen for
// the target, check each object against the signed index and decrypt it, and whose tasks on the database image are
// the engine's restore phases, placed around the copy's first start. The original is never touched.

import { type IndexedBackup, type IndexedSegment, segmentObjects } from "../repository/chain-index.js";
import { digestOf } from "../repository/digest.js";
import { type ChainId, restoreInputsKey } from "../repository/layout.js";
import type { NeededChainKey } from "../restore/window.js";
import {
  type Engine,
  type RestorePhase,
  type RenderedSettings,
  type RestoreRequest,
  type StoredBackup,
  type StoredSegment,
  UnreadableStartupError,
  type WorkFile,
} from "../seams/engine.js";
import type { JobTask, TaskVariable } from "../seams/jobs.js";
import {
  type DatabaseDetails,
  type DatabaseRef,
  handleKey,
  type JobDefinition,
  type KnownDatabases,
  type PlatformStep,
  type ServerRef,
} from "../seams/platform.js";
import { type ResourceName, Secret } from "../seams/values.js";
import {
  knownBy,
  knownOf,
  mainAccess,
  procedureResourceName,
  readiness,
  requireNetwork,
  requireVersion,
} from "./common.js";
import {
  type DeferredPlatformStep,
  type Plan,
  type PlanStep,
  type ProcedureId,
  ProcedureRefusedError,
} from "./plan.js";

/** Where the tasks of a restore job mount its work volume. */
export const RESTORE_WORK_PATH = "/pitrus/work";

/**
 * The command of the agent program that downloads what a restore reads into the work volume, checks each object's
 * size and digest against the signed index, and decrypts it with the chain keys it is given (S09, S11).
 */
export const RESTORE_FETCH_COMMAND = "pitrus-agent restore-fetch";

/**
 * The variables of the task that downloads what a restore reads. Its inputs, which grow with the chain, are an object
 * of the repository that the restore writes (docs/adr/0040): the job's definition carries only its key, size and
 * digest, since a platform passes a definition in a bounded command.
 */
export const RESTORE_FETCH_VARIABLES = {
  /** The key of the restore's inputs in the repository ({@link restoreInputsKey}). */
  inputsKey: "PITRUS_RESTORE_INPUTS_KEY",
  /** Their size in bytes. */
  inputsSize: "PITRUS_RESTORE_INPUTS_SIZE",
  /** Their digest, which the task checks the inputs it reads against, and refuses any other content. */
  inputsDigest: "PITRUS_RESTORE_INPUTS_DIGEST",
  /** JSON, secret: the private key of each chain, by chain identifier. */
  chainKeys: "PITRUS_CHAIN_KEYS",
  /** Where the work volume is mounted. */
  workPath: "PITRUS_WORK_PATH",
} as const;

/**
 * What a restore gives its fetch task to read (docs/adr/0040): the objects to download, each with its file name in the
 * work volume, and the files to write beside them. It holds no secret, and is neither encrypted nor signed: the
 * digest the job's definition carries is what the task trusts.
 */
export interface RestoreInputs {
  readonly format: 1;
  readonly type: "restore-inputs";
  readonly objects: readonly FetchedObject[];
  /** The engine's files, written into the work volume beside the objects (`RestorePlan.workFiles`). */
  readonly files: readonly WorkFile[];
}

/** The bytes of a restore's inputs, as the repository stores them: JSON, in UTF-8. */
export function restoreInputsBytes(inputs: Omit<RestoreInputs, "format" | "type">): Uint8Array {
  const document: RestoreInputs = {
    format: 1,
    type: "restore-inputs",
    objects: inputs.objects.map((object) => ({
      file: object.file,
      ...(object.append === true ? { append: true as const } : {}),
      key: object.key,
      size: object.size,
      digest: object.digest,
      encryptedWith: object.encryptedWith,
    })),
    files: inputs.files.map((file) => ({ name: file.name, content: file.content })),
  };
  return new TextEncoder().encode(JSON.stringify(document));
}

/**
 * An object the restore job downloads, as the fetch task reads it. The objects of one file follow each other, those
 * after the first marked `append`: a segment uploaded in pieces (docs/adr/0060).
 */
export interface FetchedObject {
  readonly file: string;
  /** Whether the object follows, in the same file, the object before it. */
  readonly append?: true;
  readonly key: string;
  readonly size: number;
  readonly digest: string;
  readonly encryptedWith: ChainId;
}

/**
 * What a restore reads, as its plan needs it: a {@link RestoreSource} without what only choosing it used. Plain data,
 * without a date, that a procedure keeps as it is when it plans the restore, so that a resumed restore reads what its
 * first run chose, even once the window moved on or the agent listed a later upload of the last segment.
 */
export interface RestoreSelection {
  readonly chain: { readonly chain: ChainId; readonly engine: { readonly name: string; readonly version: string } };
  readonly backups: readonly Pick<IndexedBackup, "number" | "kind" | "start" | "end" | "object">[];
  /** A segment uploaded in pieces has its `pieces`; a selection kept before them has none (docs/adr/0060). */
  readonly segments: readonly Pick<IndexedSegment, "start" | "end" | "complete" | "pieces" | "object">[];
  readonly keys: readonly NeededChainKey[];
  readonly writtenBy: readonly string[];
}

/** The selection of a restore source, as plain data to keep. */
export function restoreSelection(source: RestoreSelection): RestoreSelection {
  const object = (record: IndexedBackup["object"]) => ({
    key: record.key,
    size: record.size,
    digest: record.digest,
    encryptedWith: record.encryptedWith,
  });
  return {
    chain: {
      chain: source.chain.chain,
      engine: { name: source.chain.engine.name, version: source.chain.engine.version },
    },
    backups: source.backups.map((backup) => ({
      number: backup.number,
      kind: backup.kind,
      start: backup.start,
      end: backup.end,
      object: object(backup.object),
    })),
    segments: source.segments.map((segment) => ({
      start: segment.start,
      end: segment.end,
      complete: segment.complete,
      ...(segment.pieces === undefined ? {} : { pieces: segment.pieces.map(object) }),
      object: object(segment.object),
    })),
    keys: source.keys.map((key) => ({
      chain: key.chain,
      sealedKey: { key: key.sealedKey.key, size: key.sealedKey.size, digest: key.sealedKey.digest },
      publicKey: key.publicKey,
    })),
    writtenBy: [...source.writtenBy],
  };
}

/** A chain key opened by the master key, where it opens (ADR 0007), for a restore. */
export interface ChainKey {
  readonly chain: ChainId;
  readonly key: Secret;
}

/** What a restore takes. */
export interface RestoreInput {
  readonly id: ProcedureId;
  readonly engine: Engine;
  /** The version of the engine the original runs. */
  readonly version: string;
  /** The original as the platform reads it, or as the person entered it, its main password included. */
  readonly original: DatabaseDetails;
  /** The minute to restore to, in UTC. */
  readonly target: Date;
  /** What a restore to the target reads: a `RestoreSource`, or its {@link restoreSelection}. */
  readonly source: RestoreSelection;
  /** The chain keys the source needs, opened by the master key. */
  readonly chainKeys: readonly ChainKey[];
  /** The variables by which a task on the agent image reaches the repository, its keys as secrets. */
  readonly storage: readonly TaskVariable[];
  readonly agentImage: string;
  /**
   * The image the copy runs, in place of the original's: a later release of the same family, when the original runs
   * an older one than the release that wrote the chains. The first job checks it (`RestorePlan.imageCheck`).
   */
  readonly image?: string;
}

/** The name of the database a restore creates. */
export function restoredName(id: ProcedureId): ResourceName {
  return procedureResourceName(id, "restore");
}

/** The name of the job that, after the copy's first start, finishes the restore and takes its summary. */
export function restoreOpenJob(id: ProcedureId): ResourceName {
  return procedureResourceName(id, "restore", "open");
}

/**
 * The task of the restore's first job that checks the copy's image (`RestorePlan.imageCheck`), under a name the
 * interface reads: when it fails, the step is blocked with `job-failed`, and the remedy is another image.
 */
export const IMAGE_CHECK_TASK = "check-image";

/** The task of the last job of a restore that prints its summary (`readRestoreSummary`). */
export const SUMMARY_TASK = "summary";

function fetchTask(input: RestoreInput): {
  task: (inputs: Uint8Array) => JobTask;
  objects: readonly FetchedObject[];
  request: Omit<RestoreRequest, "database" | "startup" | "leftOut">;
} {
  const { source } = input;
  const objects: FetchedObject[] = [];
  const backups: StoredBackup[] = source.backups.map((backup) => {
    const file = `backup-${String(backup.number)}`;
    objects.push({ file, ...objectOf(backup.object) });
    return { file, kind: backup.kind, start: backup.start, end: backup.end };
  });
  const segments: StoredSegment[] = source.segments.map((segment, index) => {
    const file = `segment-${String(index)}`;
    segmentObjects(segment).forEach((object, position) => {
      objects.push({ file, ...(position === 0 ? {} : { append: true as const }), ...objectOf(object) });
    });
    return { file, start: segment.start, end: segment.end, complete: segment.complete };
  });
  const keys: Record<string, string> = {};
  for (const needed of source.keys) {
    const given = input.chainKeys.find((chainKey) => chainKey.chain === needed.chain);
    if (given === undefined) {
      throw new ProcedureRefusedError("missing-chain-key", "A chain key the restore needs was not given.");
    }
    keys[needed.chain] = given.key.reveal();
  }
  const task = (inputs: Uint8Array): JobTask => ({
    name: "fetch",
    image: "agent",
    script: RESTORE_FETCH_COMMAND,
    variables: [
      { name: RESTORE_FETCH_VARIABLES.inputsKey, value: restoreInputsKey(input.id) },
      { name: RESTORE_FETCH_VARIABLES.inputsSize, value: String(inputs.length) },
      { name: RESTORE_FETCH_VARIABLES.inputsDigest, value: digestOf(inputs) },
      { name: RESTORE_FETCH_VARIABLES.chainKeys, value: Secret.of(JSON.stringify(keys)) },
      { name: RESTORE_FETCH_VARIABLES.workPath, value: RESTORE_WORK_PATH },
      ...input.storage,
    ],
    workPath: RESTORE_WORK_PATH,
    network: false,
    after: [],
  });
  return {
    task,
    objects,
    request: {
      version: input.version,
      writtenBy: input.source.writtenBy,
      target: input.target,
      dataPath: input.original.dataPath,
      workPath: RESTORE_WORK_PATH,
      backups,
      segments,
    },
  };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** The names of the original's variables a copy's start-up leaves out, each once. */
function leftOutVariables(original: RenderedSettings, copy: RenderedSettings): string[] {
  const kept = new Set((copy.environment ?? []).map((variable) => variable.name));
  return [...new Set((original.environment ?? []).map((variable) => variable.name))].filter((name) => !kept.has(name));
}

function objectOf(object: { key: string; size: number; digest: string; encryptedWith: ChainId }) {
  return { key: object.key, size: object.size, digest: object.digest, encryptedWith: object.encryptedWith };
}

/**
 * Groups of tasks in order: a task that waits for none waits for every task of the group before it.
 *
 * @throws If two tasks share a name.
 */
function inOrder(groups: readonly (readonly JobTask[])[]): JobTask[] {
  const tasks: JobTask[] = [];
  let previous: string[] = [];
  for (const group of groups) {
    if (group.length === 0) continue;
    const ordered = group.map((task) =>
      task.after.length === 0 && previous.length > 0 ? { ...task, after: previous } : task,
    );
    tasks.push(...ordered);
    previous = ordered.map((task) => task.name);
  }
  if (new Set(tasks.map((task) => task.name)).size !== tasks.length) {
    throw new Error("Two tasks of a restore job share a name.");
  }
  return tasks;
}

/**
 * Restores a database next to the original. For an engine that prepares the storage: the copy created, unstarted; the
 * job that downloads and reconstructs into its data volume, then deleted with its work volume, so that no decrypted
 * backup outlives it; the first start; the job that waits for the copy to answer, finishes the restore (the restore
 * settings removed) and takes the summary. For an engine that reloads a started database: the copy created and
 * started empty, then one job that downloads, loads and replays through the network, then takes the summary.
 * Cleaned up before its end, the procedure deletes its jobs and the copy.
 *
 * @throws {@link ProcedureRefusedError} If the engine does not support the version or did not take the chain, the
 *   original is detached from the platform's network, the engine cannot read or neutralize the original's start-up, a
 *   chain key is missing, or the main password is not known.
 */
export function restorePlan(input: RestoreInput): Plan {
  const { engine, original, source } = input;
  requireVersion(engine, input.version);
  // A chain taken at another version of the same family restores: a minor upgrade since does not stop a restore.
  if (
    source.chain.engine.name !== engine.name ||
    !engine.supports(source.chain.engine.version) ||
    engine.versionFamily(source.chain.engine.version) !== engine.versionFamily(input.version)
  ) {
    throw new ProcedureRefusedError(
      "engine-mismatch",
      "The chain was taken by another engine or another family of versions than the database runs.",
    );
  }
  requireNetwork(original);
  let startup: RenderedSettings;
  try {
    startup = engine.restoredStartup(original.startup, {
      image: input.image ?? original.image,
      dataPath: original.dataPath,
    });
  } catch (error) {
    if (error instanceof UnreadableStartupError) {
      throw new ProcedureRefusedError("unreadable-startup", error.message);
    }
    throw error;
  }
  // The tasks are written once the copy's host name is known; the chain keys are checked now, and the inputs written
  // from the engine's files, which do not depend on the host.
  const fetchedNow = fetchTask(input);
  const leftOut = leftOutVariables(original.startup, startup);
  const preview = engine.restore({ ...fetchedNow.request, database: mainAccess(original), startup, leftOut });
  const inputs = restoreInputsBytes({ objects: fetchedNow.objects, files: preview.workFiles ?? [] });

  const name = restoredName(input.id);
  const copy = { name };
  const needs = [{ database: copy, facts: ["host"] as const }];

  /** The engine's restore phases and the fetch task, written for the copy once its host name is known. */
  const phases = (known: KnownDatabases) => {
    const host = known[handleKey(copy)]?.host;
    if (host === undefined) {
      throw new Error("The restored database's host name is not known yet.");
    }
    const access = mainAccess(original, host);
    const fetched = fetchTask(input);
    const plan = engine.restore({ ...fetched.request, database: access, startup, leftOut });
    if (!sameBytes(restoreInputsBytes({ objects: fetched.objects, files: plan.workFiles ?? [] }), inputs)) {
      throw new Error("The restore's inputs differ from those it wrote.");
    }
    return { access, fetch: fetched.task(inputs), plan };
  };
  const usesWork = (phases: readonly RestorePhase[]) =>
    phases.some((phase) => phase.tasks.some((task) => task.workPath !== undefined));

  const prepares = engine.capabilities(input.version).restoreMode === "prepare-storage";
  // The image is checked first, in the restore's first job, before anything is downloaded or written.
  const checkedIn: RestorePhase["when"] = prepares ? "before-start" : "after-start";
  const job = (jobName: ResourceName, when: RestorePhase["when"]): DeferredPlatformStep => ({
    needs,
    build(known) {
      const { access, fetch, plan } = phases(known);
      const own = plan.phases.filter((phase) => phase.when === when);
      const check = when === checkedIn ? [{ ...plan.imageCheck, name: IMAGE_CHECK_TASK }] : [];
      const first = [
        ...(when === "after-start" ? readiness(engine, [["ready", access]]) : []),
        ...(usesWork(own) ? [fetch] : []),
      ];
      const last = when === "after-start" ? [{ ...engine.restoreSummary(access), name: SUMMARY_TASK }] : [];
      const tasks = inOrder([check, first, ...own.map((phase) => phase.tasks), last]);
      const definition: JobDefinition = { name: jobName, database: copy, agentImage: input.agentImage, tasks };
      return { kind: "run-job", job: definition };
    },
  });

  const create: PlatformStep = {
    kind: "create-database",
    name,
    like: original.ref,
    startup,
    ...(input.image === undefined ? {} : { image: input.image }),
  };
  return {
    ...restoreSteps(input.id, original.server, prepares, create, job, inputs),
    known: knownBy({ ref: original.ref }, knownOf(original)),
  };
}

/**
 * The steps of a restore and of its clean-up, the same in a plan to run and in a plan to clean up. A clean-up never
 * writes the inputs, and has none to give: it deletes them by their key alone.
 */
function restoreSteps(
  id: ProcedureId,
  server: ServerRef,
  prepares: boolean,
  create: PlatformStep,
  job: (name: ResourceName, when: RestorePhase["when"]) => DeferredPlatformStep,
  inputs: Uint8Array | undefined,
): Omit<Plan, "known"> {
  const copy = { name: restoredName(id) };
  const fill = procedureResourceName(id, "restore", "fill");
  const open = restoreOpenJob(id);
  const start: PlanStep = { id: "start", kind: "platform", platform: { kind: "start-database", database: copy } };
  // The job that downloads reads the inputs: one a rule of the bucket expired while the restore was interrupted is
  // written again before it is deployed (docs/adr/0040).
  const inputsKey = restoreInputsKey(id);
  const reads = [{ key: inputsKey, ...(inputs === undefined ? {} : { content: inputs }) }];
  const openJob: PlanStep[] = [
    {
      id: "open",
      kind: "platform",
      platform: job(open, "after-start"),
      ...(prepares ? {} : { reads }),
    },
    { id: "remove-open", kind: "platform", platform: { kind: "delete-job", name: open, server } },
  ];
  const first: PlanStep = { id: "create", kind: "platform", platform: create };
  // The inputs, written before anything is created; deleted once the jobs that read them are, unless the storage
  // refuses, when the rule of the bucket for their folder expires them (docs/adr/0040).
  const writeInputs: PlanStep = {
    id: "write-inputs",
    kind: "storage",
    operation: { kind: "put-object", key: inputsKey, content: inputs ?? new Uint8Array() },
  };
  const removeInputs: PlanStep = {
    id: "remove-inputs",
    kind: "storage",
    operation: { kind: "delete-objects", keys: [inputsKey], mayStay: true },
  };
  const steps: PlanStep[] = prepares
    ? [
        writeInputs,
        first,
        { id: "fill", kind: "platform", platform: job(fill, "before-start"), reads },
        { id: "remove-fill", kind: "platform", platform: { kind: "delete-job", name: fill, server } },
        removeInputs,
        start,
        ...openJob,
      ]
    : [writeInputs, first, start, ...openJob, removeInputs];
  return {
    procedure: "restore",
    id,
    notices: [],
    steps,
    cleanUp: [
      ...(prepares
        ? [{ id: "remove-fill", kind: "platform", platform: { kind: "delete-job", name: fill, server } } as const]
        : []),
      { id: "remove-open", kind: "platform", platform: { kind: "delete-job", name: open, server } },
      removeInputs,
      { id: "delete-copy", kind: "platform", platform: { kind: "delete-database", database: copy } },
    ],
    marks: {},
  };
}

/** What the clean-up of a restore takes: only names, none of the original's facts. */
export interface RestoreCleanUpInput {
  readonly id: ProcedureId;
  /** Whether the restore prepares the storage (a job that fills the copy before it starts), as when planned. */
  readonly prepares: boolean;
  /** The original, as the registry names it. */
  readonly original: DatabaseRef;
  /** The server the restore's jobs and copy run on, the original's when it was planned. */
  readonly server: ServerRef;
}

/**
 * The plan of the clean-up of a restore: it deletes the restore's jobs, then the copy, by their names, and reads
 * nothing of the original. An original detached, deleted, or whose main password is no longer held does not keep the
 * jobs on the platform, the one that holds the chain keys among them. Its steps are those of the restore, for the
 * progress to follow them, but a clean-up never carries them out: its jobs are never built.
 */
export function restoreCleanUpPlan(input: RestoreCleanUpInput): Plan {
  const job = (): DeferredPlatformStep => ({
    needs: [],
    build() {
      throw new Error("A clean-up of a restore builds none of its jobs.");
    },
  });
  return {
    ...restoreSteps(
      input.id,
      input.server,
      input.prepares,
      { kind: "create-database", name: restoredName(input.id), like: input.original },
      job,
      undefined,
    ),
    known: {},
  };
}

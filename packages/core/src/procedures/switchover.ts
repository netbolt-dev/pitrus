// The two switchovers (architecture, section 3.4), deliberate and confirmed by typing: copy the restored database back
// into the original, or point the applications at the restored database. Pitrus never touches the applications: what
// is done to them is a step for the person.

import type { ChainIndex } from "../repository/chain-index.js";
import {
  type AddOnDatabase,
  type CopiedDatabase,
  COPY_BACK_LOG_PER_BYTE,
  type CopyBackCheck,
  type RemovedObject,
} from "../seams/copy-back.js";
import type { Engine } from "../seams/engine.js";
import type { DatabaseDetails } from "../seams/platform.js";
import type { ResourceName } from "../seams/values.js";
import type { AgentChange } from "./activation.js";
import {
  after,
  knownBy,
  knownOf,
  mainAccess,
  procedureResourceName,
  readiness,
  requireNetwork,
  requireVersion,
} from "./common.js";
import { type Plan, type ProcedureId, ProcedureRefusedError, type Warning } from "./plan.js";

/** A restored database, as the restore left it. */
export interface RestoredDatabase {
  readonly name: ResourceName;
  /** Its host name on the platform's network, which its creation gave. */
  readonly host: string;
}

/** Where the check of a copy back mounts its work volume, which lies where the original's data does. */
export const COPY_BACK_CHECK_WORK_PATH = "/pitrus/work";

/** What checking a copy back takes. */
export interface CopyBackCheckInput {
  readonly id: ProcedureId;
  readonly engine: Engine;
  readonly version: string;
  /** The original, whose content the copy back would replace. */
  readonly original: DatabaseDetails;
  readonly restored: RestoredDatabase;
  readonly agentImage: string;
}

/**
 * Checks a copy back before the person confirms it (docs/adr/0029): a job on the original's server, once both
 * databases answer, whose check task reads both instances and changes nothing, then deleted. The caller reads the
 * check task's output before the job is deleted (`PlatformSession.readJobLogs`), and the engine reads it
 * (`Engine.readCopyBackCheck`) into what {@link copyBackPlan} takes. Not destructive: no confirmation.
 *
 * @throws {@link ProcedureRefusedError} If the engine does not support the version, the original is detached from the
 *   platform's network, or its main password is not known.
 */
export function copyBackCheckPlan(input: CopyBackCheckInput): Plan {
  const { engine, original } = input;
  requireVersion(engine, input.version);
  requireNetwork(original);
  const into = mainAccess(original);
  const from = mainAccess(original, input.restored.host);
  const job = copyBackCheckJobName(input.id);
  return {
    procedure: "copy-back-check",
    id: input.id,
    notices: [],
    known: knownBy({ ref: original.ref }, knownOf(original)),
    steps: [
      {
        id: "check",
        kind: "platform",
        platform: {
          kind: "run-job",
          job: {
            name: job,
            database: { ref: original.ref },
            agentImage: input.agentImage,
            tasks: after(
              readiness(engine, [
                ["ready", into],
                ["ready-restored", from],
              ]),
              [engine.copyBackCheck(from, into, COPY_BACK_CHECK_WORK_PATH)],
            ),
          },
        },
      },
      { id: "remove-check", kind: "platform", platform: { kind: "delete-job", name: job, server: original.server } },
    ],
    cleanUp: [
      { id: "remove-check", kind: "platform", platform: { kind: "delete-job", name: job, server: original.server } },
    ],
    marks: {},
  };
}

/** The name of the job of a copy-back check, whose check task's output its caller reads before it is deleted. */
export function copyBackCheckJobName(id: ProcedureId): ResourceName {
  return procedureResourceName(id, "copy-back", "check");
}

/** What copying back takes. */
export interface CopyBackInput {
  readonly id: ProcedureId;
  readonly engine: Engine;
  readonly version: string;
  /** The original, whose content is replaced, its main password included: the restored database has the same. */
  readonly original: DatabaseDetails;
  readonly restored: RestoredDatabase;
  /** The minute the restored database was restored to. */
  readonly target: Date;
  readonly agentImage: string;
  /** The agent, with the directive to take a full backup of the original. */
  readonly agent: AgentChange;
  /** What the check of the copy back found ({@link copyBackCheckPlan}), which the person confirms. */
  readonly check: CopyBackCheck;
  /** The pace of the original's latest full backup ({@link latestFullBackup}), when its chains list one. */
  readonly latestFullBackup?: FullBackupPace;
  /**
   * The most log the agent takes off the original and holds waiting for its uploads (its outbox), which the original
   * then no longer keeps for it.
   */
  readonly agentQueueBytes?: number;
  /**
   * Copies every database again, those a copy back from this restored database already replaced included
   * (`CopyBackCheck.alreadyCopied`): what was written in them since is then replaced too.
   */
  readonly copyAgain?: boolean;
}

/** What a full backup uploaded, and how long it ran: from its start to its end, the checkpoint it waited for included. */
export interface FullBackupPace {
  readonly bytes: number;
  readonly seconds: number;
}

/** The pace of the latest full backup the chains of a database list, if any lasted at least a second. */
export function latestFullBackup(chains: readonly ChainIndex[]): FullBackupPace | undefined {
  const full = chains
    .flatMap((chain) => chain.backups)
    .filter((backup) => backup.kind === "full")
    .map((backup) => ({
      end: backup.times.end.getTime(),
      bytes: backup.object.size,
      seconds: (backup.times.end.getTime() - backup.times.start.getTime()) / 1000,
    }))
    .filter((backup) => backup.seconds >= 1)
    .sort((a, b) => a.end - b.end)
    .at(-1);
  return full === undefined ? undefined : { bytes: full.bytes, seconds: full.seconds };
}

/** How many of the objects removed the confirmation shows; the count says how many in all. */
export const SHOWN_REMOVED_OBJECTS = 50;

function switchoverWarnings(target: Date): Warning[] {
  return [{ kind: "later-writes-lost", target }, { kind: "writes-during-check-lost" }];
}

/**
 * Refuses a copy back the check found impossible: other databases, too little space, too small a lock table, roles
 * missing from the original, a tool of a release the copy back refuses, an add-on whose versions differ in a database
 * it loads. The server asks it when the person plans the copy back, before any key is handed over.
 *
 * @param copyAgain Whether it copies the databases already copied back again ({@link CopyBackInput.copyAgain}).
 * @throws {@link ProcedureRefusedError} With the code of the first reason found.
 */
export function requireCopyable(check: CopyBackCheck, copyAgain = false): void {
  if (check.onlyRestored.length > 0 || check.onlyOriginal.length > 0) {
    throw new ProcedureRefusedError(
      "databases-differ",
      "The restored instance and the original do not have the same databases: create or drop them by hand first, " +
        "or point the applications at the restored database.",
    );
  }
  if (check.space.freeBytes !== undefined && check.space.freeBytes < check.space.neededBytes) {
    throw new ProcedureRefusedError(
      "not-enough-space",
      "The space free where the original keeps its data is less than the copy back needs.",
    );
  }
  if (check.locks.needed > check.locks.available) {
    throw new ProcedureRefusedError(
      "lock-table-too-small",
      "The original's lock table cannot hold the copy back of its largest database in one transaction: raise it in " +
        "its start-up settings, and restart it.",
    );
  }
  if (check.missingRoles.length > 0) {
    throw new ProcedureRefusedError(
      "roles-missing",
      `The restored databases' objects name roles the original does not have (${check.missingRoles.join(", ")}): ` +
        "create them in the original first.",
    );
  }
  const tool = check.outdatedTool;
  if (tool !== undefined) {
    throw new ProcedureRefusedError(
      "tool-outdated",
      `The original's image holds ${tool.name} ${tool.release}, which the copy back refuses: give it an image that ` +
        `holds ${tool.needed} or later.`,
    );
  }
  const addOn = check.addOnVersions;
  const differing = loaded<AddOnDatabase>(addOn?.databases ?? [], check, copyAgain);
  if (addOn !== undefined && differing.length > 0) {
    throw new ProcedureRefusedError(
      "add-on-versions-differ",
      `The copy back loads ${addOn.name} only at the version the original's image creates ` +
        `(${addOn.created ?? "none"}), which these databases do not hold on both sides: ` +
        `${differing.map((database) => database.name).join(", ")}. Give both sides the same image, then update it ` +
        "where it is older.",
    );
  }
}

/** Of the databases given, those a copy back loads: all, but those already copied back unless it copies them again. */
function loaded<T extends { readonly name: string }>(
  databases: readonly T[],
  check: CopyBackCheck,
  copyAgain: boolean,
): readonly T[] {
  if (copyAgain) return databases;
  const copied = new Set(check.alreadyCopied);
  return databases.filter((database) => !copied.has(database.name));
}

function loadedDatabases(input: CopyBackInput): readonly CopiedDatabase[] {
  return loaded(input.check.databases, input.check, input.copyAgain === true);
}

/**
 * The gap in the original's protection a copy back may leave when it writes more log than the original keeps for the
 * agent and the agent holds for its uploads. The log written is the size of the databases loaded times 1.6, indexes
 * included ({@link COPY_BACK_LOG_PER_BYTE}); the next full backup's duration scales the latest one's by the size of
 * the databases after the copy back to their size before.
 */
function protectionGap(input: CopyBackInput): Warning | undefined {
  const { check, latestFullBackup: pace, agentQueueBytes } = input;
  const loaded = loadedDatabases(input);
  const databaseBytes = loaded.reduce((sum, database) => sum + database.restoredBytes, 0);
  if (check.logBoundBytes === undefined) return undefined;
  if (databaseBytes * COPY_BACK_LOG_PER_BYTE <= check.logBoundBytes + (agentQueueBytes ?? 0)) return undefined;
  const originalBytes = loaded.reduce((sum, database) => sum + database.originalBytes, 0);
  return {
    kind: "protection-gap",
    databaseBytes,
    logBoundBytes: check.logBoundBytes,
    ...(agentQueueBytes === undefined ? {} : { agentQueueBytes }),
    ...(pace === undefined ? {} : { uploadBytesPerSecond: Math.round(pace.bytes / pace.seconds) }),
    ...(pace === undefined || originalBytes <= 0
      ? {}
      : { fullBackupSeconds: Math.round((pace.seconds * databaseBytes) / originalBytes) }),
  };
}

/** The warnings of a copy back, from what its check found. */
function copyBackWarnings(input: CopyBackInput): Warning[] {
  const { check } = input;
  const warnings = switchoverWarnings(input.target);
  if (!input.engine.capabilities(input.version).atomicCopyBack) {
    warnings.push({ kind: "copy-back-not-atomic" });
  }
  if (check.removedCount > 0) {
    warnings.push({
      kind: "objects-removed",
      count: check.removedCount,
      shown: shownRemoved(check.removed).slice(0, SHOWN_REMOVED_OBJECTS),
    });
  }
  if (check.sessions.length > 0) {
    warnings.push({ kind: "clients-connected", sessions: check.sessions });
  }
  const loaded = loadedDatabases(input);
  warnings.push({
    kind: "copy-back-size",
    databases: loaded,
    bytes: loaded.reduce((sum, database) => sum + database.restoredBytes, 0),
    ...(check.logBoundBytes === undefined ? {} : { logBoundBytes: check.logBoundBytes }),
  });
  if (loaded.length > 1) {
    warnings.push({ kind: "copy-back-by-database", databases: loaded.length });
  }
  if (input.copyAgain !== true && check.alreadyCopied.length > 0) {
    warnings.push({ kind: "databases-already-copied", databases: check.alreadyCopied });
  }
  const gap = protectionGap(input);
  if (gap !== undefined) warnings.push(gap);
  warnings.push({ kind: "instance-kept" });
  return warnings;
}

/**
 * The objects removed worth showing: a part of an object removed with it (a column of a table removed, written
 * `<kind> column` and named after the table) says nothing more, and is left out.
 */
export function shownRemoved(removed: readonly RemovedObject[]): RemovedObject[] {
  const named = new Set(removed.map((object) => `${object.database}\u0000${object.kind}\u0000${object.name}`));
  return removed.filter((object) => {
    const parent = /^(.+) column$/u.exec(object.kind)?.[1];
    if (parent === undefined) return true;
    const dot = object.name.lastIndexOf(".");
    return dot < 0 || !named.has(`${object.database}\u0000${parent}\u0000${object.name.slice(0, dot)}`);
  });
}

/**
 * Copies the restored database back into the original, as its check found it (docs/adr/0029): the person stops the
 * applications that write to it; the copy-back job, once both databases answer, which checks again what the person
 * confirmed and replaces each database of the original, what the restored one does not have removed with it; the
 * person restarts the applications; the agent redeployed with the directive of a full backup. The original keeps its
 * name, its volume and its backups.
 *
 * @throws {@link ProcedureRefusedError} If the engine does not support the version, the original is detached from the
 *   platform's network, its main password is not known, or the check found the copy back impossible
 *   ({@link requireCopyable}).
 */
export function copyBackPlan(input: CopyBackInput): Plan {
  const { engine, original } = input;
  requireVersion(engine, input.version);
  requireNetwork(original);
  requireCopyable(input.check, input.copyAgain);
  const into = mainAccess(original);
  const from = mainAccess(original, input.restored.host);
  const job = procedureResourceName(input.id, "copy-back", "copy");
  const marksJob = procedureResourceName(input.id, "copy-back", "clear");
  return {
    procedure: "copy-back",
    id: input.id,
    notices: [],
    confirmation: { expected: original.name, warnings: copyBackWarnings(input) },
    known: knownBy({ ref: original.ref }, knownOf(original)),
    steps: [
      { id: "stop-applications", kind: "person", action: { kind: "stop-applications", database: original.name } },
      {
        id: "copy",
        kind: "platform",
        platform: {
          kind: "run-job",
          job: {
            name: job,
            database: { ref: original.ref },
            agentImage: input.agentImage,
            tasks: after(
              readiness(engine, [
                ["ready", into],
                ["ready-restored", from],
              ]),
              engine.copyBack(
                from,
                into,
                input.copyAgain === true
                  ? { removedDigest: input.check.copyAgainDigest, copyAgain: true }
                  : { removedDigest: input.check.removedDigest },
              ),
            ),
          },
        },
      },
      { id: "remove-copy", kind: "platform", platform: { kind: "delete-job", name: job, server: original.server } },
      { id: "restart-applications", kind: "person", action: { kind: "restart-applications", database: original.name } },
      { id: "agent", kind: "platform", platform: { kind: "deploy-agent", agent: input.agent.definition } },
    ],
    // Cleaned up, the copy back leaves the original as the interruption left it, but for what it kept to resume by:
    // a later copy back from this restored database then copies every database again. The person restarts the
    // applications they stopped, once they know which database to point them at.
    cleanUp: [
      { id: "remove-copy", kind: "platform", platform: { kind: "delete-job", name: job, server: original.server } },
      {
        id: "clear-marks",
        kind: "platform",
        platform: {
          kind: "run-job",
          job: {
            name: marksJob,
            database: { ref: original.ref },
            agentImage: input.agentImage,
            tasks: after(readiness(engine, [["ready", into]]), engine.copyBackMarksCleared(input.restored.host, into)),
          },
        },
      },
      {
        id: "remove-clear-marks",
        kind: "platform",
        platform: { kind: "delete-job", name: marksJob, server: original.server },
      },
      { id: "restart-applications", kind: "person", action: { kind: "restart-applications", database: original.name } },
    ],
    marks: {},
  };
}

// The repoint has a file of its own (repoint.ts), with the steps that give the copy back what the restore kept off.
export { repointPlan, type RepointInput } from "./repoint.js";

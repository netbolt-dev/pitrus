// The model of procedures (docs/adr/0016-procedures-as-plans.md): what the core computes for an administration
// procedure, without side effects. A plan is a list of steps, each an intent: a platform step (ADR 0005), a step for
// the person, an operation on the repository, or a wait on what the agent reports. The shell (`shell.ts`) carries
// them out with a platform API key, or shows them to the person in manual mode, and keeps a lasting cursor of the
// steps it finished.

import type { AgentId, DatabaseId } from "../repository/layout.js";
import type { ConnectedSession, CopiedDatabase, RemovedObject } from "../seams/copy-back.js";
import type { ActivationNotice, DatabaseNote } from "../seams/engine.js";
import type {
  DatabaseHandle,
  JobReport,
  KnownDatabase,
  KnownDatabases,
  NotCopiedSetting,
  PlatformStep,
  StepOutcome,
} from "../seams/platform.js";
import type { ResourceName, TimeRange } from "../seams/values.js";

/** The procedures of the architecture, section 4.3. */
export type ProcedureKind =
  | "install-agent"
  | "configure-agent"
  | "update-agent"
  | "activate"
  | "deactivate"
  | "restore"
  | "copy-back-check"
  | "copy-back"
  | "repoint"
  | "discard"
  | "delete-backups";

declare const procedureIdBrand: unique symbol;

/**
 * The identifier Pitrus gives a procedure when it plans it, the owner of the names of what the procedure creates:
 * lower-case letters and digits, at most {@link MAX_PROCEDURE_ID_LENGTH} characters, so that every name a procedure
 * derives from it leaves room for the names an adapter derives in turn (`derivedResourceName`). Without a hyphen, the
 * identifier never runs into the purpose or the detail that follow it in a name: `pitrus-restore-abc-fill` is the job
 * `fill` of the procedure `abc`, and never the copy of a procedure `abc-fill`.
 */
export type ProcedureId = string & { readonly [procedureIdBrand]: true };

/** The longest procedure identifier. */
export const MAX_PROCEDURE_ID_LENGTH = 20;

const IDENTIFIER = /^[a-z0-9]+$/u;

/**
 * Reads a procedure identifier.
 *
 * @throws If it holds anything but lower-case letters and digits, or is longer than 20 characters.
 */
export function procedureId(text: string): ProcedureId {
  if (!IDENTIFIER.test(text) || text.length > MAX_PROCEDURE_ID_LENGTH) {
    throw new Error(
      `A procedure identifier holds lower-case letters and digits, at most ${String(MAX_PROCEDURE_ID_LENGTH)} characters.`,
    );
  }
  return text as ProcedureId;
}

/** The identifier of a step within its plan. */
export type StepId = string;

/** Facts about a database that a step can only be written with, once an earlier step gave them. */
export interface Need {
  readonly database: DatabaseHandle;
  readonly facts: readonly (keyof KnownDatabase)[];
}

/**
 * A platform step written once earlier steps gave what it needs: the tasks of a restore reach the restored database
 * by its host name, which the platform gives when it creates it. Written from what the shell knows, without side
 * effects.
 */
export interface DeferredPlatformStep {
  readonly needs: readonly Need[];
  build(known: KnownDatabases): PlatformStep;
}

/**
 * A job whose task's exit code is an answer: 0 says yes, another code says no (ADR 0006: the engine's check of the
 * settings). Every other task of the job must succeed; a check task that stopped without a result is a failure.
 */
export interface Check {
  /** The task whose exit code answers. */
  readonly task: string;
  /** The answer the procedure needs to go on, if any: another one blocks it. */
  readonly expect?: boolean;
  /** Tasks of the job that raise a note when they exit with 1, and stop nothing; another failure of theirs does. */
  readonly notes?: readonly CheckNote[];
}

/** A task of a check's job whose exit with 1 raises a note. */
export interface CheckNote {
  readonly task: string;
  readonly note: DatabaseNote;
}

/** Runs a step only when an earlier check gave an answer; the step is skipped otherwise. */
export interface Condition {
  readonly check: StepId;
  readonly answer: boolean;
}

/**
 * What the person does to their applications, which Pitrus never touches: the interface shows it, and the person says
 * when it is done. Words of the interface, with the values they need.
 */
export type PersonAction =
  | {
      /** Stop the applications that write to a database. */
      readonly kind: "stop-applications";
      readonly database: string;
    }
  | {
      /** Start them again. */
      readonly kind: "restart-applications";
      readonly database: string;
    }
  | {
      /** Point the applications of a database at another one, and redeploy them. */
      readonly kind: "repoint-applications";
      readonly from: string;
      readonly host: string;
      readonly port: number;
    };

/** An operation of Pitrus on the repository, carried out with its own access to the storage in every access mode. */
export type StorageOperation =
  | {
      /** Write an object once: an object of another content under the key blocks the step, never overwritten. */
      readonly kind: "put-object";
      readonly key: string;
      readonly content: Uint8Array;
    }
  | {
      /** Delete objects, in order, those already gone skipped. */
      readonly kind: "delete-objects";
      readonly keys: readonly string[];
      /**
       * Whether a deletion the storage refuses to the key leaves the objects and lets the procedure go on: for objects
       * a rule of the bucket expires, which a key that may not delete leaves behind. Any other failure fails the step.
       */
      readonly mayStay?: boolean;
    }
  | {
      /**
       * Take back an object the procedure wrote: delete it only if it still holds `content` and no other object lies
       * under `prefix`, which could refer to it. Otherwise leave it, and go on.
       */
      readonly kind: "take-back-object";
      readonly key: string;
      readonly content: Uint8Array;
      readonly prefix: string;
    };

/** What a procedure waits to read in the state an agent writes to the repository. */
export type AgentCondition =
  /** The agent writes its state. */
  | "reporting"
  /** The agent's state lists the database. */
  | "tracking"
  /**
   * The agent released what the database held for it and closed its chains: its state lists the database as
   * `released`, or no longer lists it.
   */
  | "abandoned"
  /**
   * The agent, deployed again, took up the databases it followed: a state written after the deployment lists each of
   * them, with the log it holds for the agent wherever the agent read it before (docs/adr/0059).
   */
  | "resumed";

/** A database an agent followed before it was deployed again, as its last state told. */
export interface FollowedDatabase {
  readonly database: DatabaseId;
  /**
   * Whether the state told how much log the database holds for the agent. The agent reads it in the database itself,
   * and never keeps it from one start to the next: a state that tells it again proves that the new agent reached it.
   */
  readonly readsLog: boolean;
}

interface StepBase {
  readonly id: StepId;
  /** Runs the step only when an earlier check gave this answer. */
  readonly when?: Condition;
  /**
   * What the person accepts before this step, asked only when the step is carried out: a restart that a check may
   * find needless. The plan's own notices are asked before anything.
   */
  readonly notices?: readonly ActivationNotice[];
}

/**
 * An object of the repository a step's job reads, which an earlier step wrote. Before the step is carried out, the
 * shell checks that it is still there: a rule of the bucket may have expired it while the procedure was interrupted. One
 * gone is written again from `content`, or, when the plan cannot give it again, stops the procedure (`input-gone`).
 */
export interface ReadObject {
  readonly key: string;
  readonly content?: Uint8Array;
}

/** One step of a plan. */
export type PlanStep =
  | (StepBase & {
      readonly kind: "platform";
      readonly platform: PlatformStep | DeferredPlatformStep;
      /** For a job whose task's exit code is an answer. */
      readonly check?: Check;
      /** The objects of the repository the step's job reads, written by an earlier step. */
      readonly reads?: readonly ReadObject[];
    })
  | (StepBase & { readonly kind: "person"; readonly action: PersonAction })
  | (StepBase & { readonly kind: "storage"; readonly operation: StorageOperation })
  | (StepBase & {
      readonly kind: "agent";
      readonly agent: AgentId;
      readonly database?: DatabaseId;
      readonly until: Exclude<AgentCondition, "resumed">;
    })
  | (StepBase & {
      readonly kind: "agent";
      readonly agent: AgentId;
      readonly until: "resumed";
      /** The databases the agent must take up again. */
      readonly followed: readonly FollowedDatabase[];
    });

/** What the person is warned of before typing the confirmation of a destructive procedure. Codes the interface translates. */
export type Warning =
  /** What was written after the restore target is lost. */
  | { readonly kind: "later-writes-lost"; readonly target: Date }
  /** What was written while the restored database was checked is lost too, unless the applications were stopped. */
  | { readonly kind: "writes-during-check-lost" }
  /** The engine copies back statement by statement: an interrupted copy leaves the original half replaced. */
  | { readonly kind: "copy-back-not-atomic" }
  /**
   * The copy back removes what the restored database does not have: `count` objects, the first of which are
   * `shown`. The confirmation covers them, and the copy back stops if they change before it removes them.
   */
  | { readonly kind: "objects-removed"; readonly count: number; readonly shown: readonly RemovedObject[] }
  /** Clients are connected to the original: the copy back starts only once none is. */
  | { readonly kind: "clients-connected"; readonly sessions: readonly ConnectedSession[] }
  /**
   * How much the copy back writes into the original, one transaction per database, which the applications wait for
   * stopped; and the most log the original keeps meanwhile, undefined when nothing bounds it.
   */
  | {
      readonly kind: "copy-back-size";
      readonly databases: readonly CopiedDatabase[];
      readonly bytes: number;
      readonly logBoundBytes?: number;
    }
  /**
   * Each database is replaced in its own transaction, one after the other: a copy back that fails part way leaves
   * the databases before it replaced and the others as they were. Checking the copy back again then shows the
   * databases already replaced, which the next copy back leaves as they are, unless the person asks to copy them
   * again.
   */
  | { readonly kind: "copy-back-by-database"; readonly databases: number }
  /**
   * A copy back from this restored database already replaced these databases, whose objects still equal its: this
   * one leaves them as they are, and what was written in them since stays. Asking to copy them again copies them.
   */
  | { readonly kind: "databases-already-copied"; readonly databases: readonly string[] }
  /**
   * The copy back may write more log than the original keeps for the agent and than the agent holds waiting for its
   * uploads, 1.6 times the size of the databases it loads (`COPY_BACK_LOG_PER_BYTE`): the agent may then lose that
   * log, which no restore needs, and the original is protected again once the next full backup ends. The restore
   * window before the copy back stays whole.
   */
  | {
      readonly kind: "protection-gap";
      /**
       * The size of the databases after the copy back, which the next full backup reads; the log the copy back writes
       * is this size times `COPY_BACK_LOG_PER_BYTE`.
       */
      readonly databaseBytes: number;
      /** The most log the original keeps for the agent. */
      readonly logBoundBytes: number;
      /** The most log the agent holds waiting for its uploads, when the caller gives it. */
      readonly agentQueueBytes?: number;
      /** What the original's latest full backup uploaded per second, when its chain lists one. */
      readonly uploadBytesPerSecond?: number;
      /** How long the next full backup should last at that pace, for the size of the databases. */
      readonly fullBackupSeconds?: number;
    }
  /** What lives outside the databases stays as it is: accounts, the instance's settings, its subscriptions. */
  | { readonly kind: "instance-kept" }
  /** The agent stops tracking the original database, whose backups stay. */
  | { readonly kind: "original-abandoned" }
  /** The database is the one the applications use since a repoint. */
  | { readonly kind: "working-database" }
  /** Backups are deleted, and with them the instants they restored to. */
  | { readonly kind: "backups-deleted"; readonly chains: number; readonly lostWindow: readonly TimeRange[] }
  /**
   * The settings the restore kept off for good (archiving, logical replication, scheduled jobs, libraries that act
   * outside) come back to the working database from the original as it runs, and take effect at a restart of the copy
   * before the applications use it (docs/adr/0036).
   */
  | { readonly kind: "settings-given-back" }
  /**
   * What never comes back to the working database, each with its remedy: the commands that give a secret disabled in
   * the backup's files, the variables left out of its environment, its subscriptions, disabled, and the standbys,
   * which follow the original. The lists are those the restore summary read, empty when it was not read.
   */
  | {
      readonly kind: "kept-off-for-good";
      readonly secretCommands: readonly string[];
      readonly leftOutVariables: readonly string[];
      readonly subscriptions: readonly { readonly database: string; readonly subscription: string }[];
    }
  /**
   * The working database starts a new chain: it cannot be restored to a minute until its first full backup ends, the
   * original's chains restoring the minutes before the switchover. How long that backup should last, at the pace of
   * the original's latest full backup, when its chains list one.
   */
  | { readonly kind: "first-backup-pending"; readonly fullBackupSeconds?: number }
  /** The original is stopped once the agent released it, its data and settings kept. */
  | { readonly kind: "original-stopped" }
  /**
   * The original keeps running, abandoned: its scheduled jobs, subscriptions and archiving go on beside those of the
   * working database.
   */
  | { readonly kind: "original-kept-running" };

/** The text the person types to confirm a destructive procedure, with what they are warned of. */
export interface TypedConfirmation {
  readonly expected: string;
  readonly warnings: readonly Warning[];
}

/** What a finished procedure leaves for the next ones to know. */
export interface ProcedureMarks {
  /** A restored database that became the one the applications use: discarding it is discarding the working database. */
  readonly workingDatabase?: ResourceName;
}

/** The plan of a procedure, computed by the core without side effects. */
export interface Plan {
  readonly procedure: ProcedureKind;
  readonly id: ProcedureId;
  /** What the person accepts before the procedure starts: a restart of a database, a change of its nature. */
  readonly notices: readonly ActivationNotice[];
  /** The typed confirmation of a destructive procedure. */
  readonly confirmation?: TypedConfirmation;
  /** What the shell knows before the first step, of the databases the procedure starts from. */
  readonly known: KnownDatabases;
  readonly steps: readonly PlanStep[];
  /**
   * The steps that clean up a procedure interrupted before its end: they delete what it created and Pitrus alone
   * uses (jobs, a restored database not handed over yet, an agent not installed yet), each observed first, so that
   * they run from wherever the procedure stopped. A procedure whose steps cannot be undone without a decision of the
   * person (a restart, a copy back) has none for them: it resumes to its end, or another procedure undoes it.
   */
  readonly cleanUp: readonly PlanStep[];
  readonly marks: ProcedureMarks;
}

/** A step the shell finished: carried out, found done, or skipped by its condition. */
export interface FinishedStep {
  readonly id: StepId;
  readonly skipped?: true;
  /**
   * For a deletion that may leave its objects: the storage refused it to the key, and the objects stay until a rule of
   * the bucket expires them.
   */
  readonly left?: true;
  /** A check's answer. */
  readonly answer?: boolean;
  /** The notes a check's tasks raised, for the interface to show with their remedy. */
  readonly notes?: readonly DatabaseNote[];
  readonly outcome?: StepOutcome;
}

/**
 * The lasting record of a procedure (its cursor): the steps finished, in the order of the plan, and what the shell
 * learnt. Holds no secret, so that it can be stored as it is. The shell observes only the step after the last finished
 * one, since a finished step may observe differently once later steps ran (ADR 0005).
 */
export interface ProcedureProgress {
  readonly procedure: ProcedureKind;
  readonly id: ProcedureId;
  /**
   * `cleaning-up` is written before the first clean-up step, so that a procedure whose clean-up was interrupted is
   * never resumed, only cleaned up again. A progress holding every step of the plan is finished whatever its status
   * says, its last write having been interrupted.
   */
  readonly status: "running" | "finished" | "cleaning-up" | "cleaned-up";
  /** Whether the person accepted the notices and typed the confirmation. */
  readonly confirmed: boolean;
  readonly finished: readonly FinishedStep[];
  readonly known: KnownDatabases;
  /** The running settings of an original that a created database could not be given, to tell the person. */
  readonly notCopied: readonly NotCopiedSetting[];
  /**
   * What the platform created for each step, by its own reference, kept as soon as it is created: a resumed step
   * reads it again rather than create a second one beside a resource the key no longer sees.
   */
  readonly created?: readonly CreatedResource[];
  /** For each step that waits for an agent to resume, the state it then had: only a later one counts. */
  readonly agentMarks?: readonly AgentMark[];
}

/**
 * The state an agent had when a step started waiting for it to resume, its deployment done: the last one of the former
 * agent, or one the new agent had already written. Kept, so that a procedure stopped meanwhile waits for the same.
 */
export interface AgentMark {
  readonly step: StepId;
  /** The sequence of that state (`AgentState.sequence`), which grows with each state, from one agent to the next. */
  readonly sequence: number;
}

/** A resource the platform created for a step, by a reference opaque to the core. */
export interface CreatedResource {
  readonly step: StepId;
  readonly resource: string;
}

/** Why a step stops a procedure: the platform's reasons (ADR 0005), and the procedure's own. */
export type ProcedureBlockReason =
  | "name-taken"
  | "volume-not-empty"
  | "not-found"
  | "job-failed"
  | "not-created-by-pitrus"
  /** A check answered otherwise than the procedure needs, such as settings still not in effect after a restart. */
  | "unexpected-answer"
  /** An object to write once is already there with another content. */
  | "object-differs"
  /** An object a job reads is no longer in the repository, and the plan cannot write it again. */
  | "input-gone";

/** What running a procedure comes to. */
export type ProcedureResult =
  | { readonly state: "finished"; readonly progress: ProcedureProgress }
  /**
   * The person has not accepted the notices or typed the expected confirmation. Without `step`, nothing was done;
   * with it, the procedure stopped before that step, whose `notices` the person accepts before it goes on.
   */
  | {
      readonly state: "unconfirmed";
      readonly step?: StepId;
      readonly notices?: readonly ActivationNotice[];
      readonly progress: ProcedureProgress;
    }
  /** A step waits for the agent: run the procedure again later, it resumes there. */
  | { readonly state: "waiting"; readonly step: StepId; readonly progress: ProcedureProgress }
  | {
      readonly state: "blocked";
      readonly step: StepId;
      readonly reason: ProcedureBlockReason;
      /** The resource in cause, as the platform named it when it blocked the step (`Observation`). */
      readonly resource?: string;
      readonly job?: JobReport;
      readonly progress: ProcedureProgress;
    };

/** Why the core refuses to plan a procedure. Codes the interface translates. */
export type RefusalCode =
  /** The engine does not support the database's version. */
  | "unsupported-version"
  /** The chain to restore was taken by another engine or another version than the database runs. */
  | "engine-mismatch"
  /** The database is detached from the platform's network: neither jobs nor the agent reach it, nor its copy. */
  | "detached-database"
  /** The engine cannot read, or cannot neutralize, how the original starts: its settings are never copied as they are. */
  | "unreadable-startup"
  /** A chain key the restore needs was not given. */
  | "missing-chain-key"
  /** The main password of the database is not known, which the jobs reach it with. */
  | "main-password-missing"
  /** A working database is discarded only once the agent stops tracking it. */
  | "working-database-tracked"
  /** The restored instance and the original do not have the same databases: the copy back would leave some behind. */
  | "databases-differ"
  /** The space free where the original keeps its data is less than the copy back needs. */
  | "not-enough-space"
  /** The original's lock table cannot hold what the copy back of one of its databases takes in one transaction. */
  | "lock-table-too-small"
  /** The restored databases' objects name roles the original does not have: the copy back could not grant to them. */
  | "roles-missing"
  /** A tool of the original's image, which the copy back runs, is of a release it refuses. */
  | "tool-outdated"
  /** An add-on the databases hold is not at the version the original's image creates on both sides. */
  | "add-on-versions-differ";

/** Thrown when the core refuses to plan a procedure, with a code the interface translates. */
export class ProcedureRefusedError extends Error {
  constructor(
    readonly code: RefusalCode,
    message: string,
  ) {
    super(message);
    this.name = "ProcedureRefusedError";
  }
}

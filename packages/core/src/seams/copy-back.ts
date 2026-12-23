// What the engine says of a copy back before it is confirmed (docs/adr/0029): the check job reads both databases
// and the place the original lives, and the engine reads what its task printed into these neutral values, which the
// core plans the copy back with and the interface shows before the person types the confirmation.

/** A database of the instance the copy back replaces, the size of its copy as the restored database holds it. */
export interface CopiedDatabase {
  readonly name: string;
  /** Its size in the restored database: what the copy writes into the original. */
  readonly restoredBytes: number;
  /** Its size in the original, which the copy replaces. */
  readonly originalBytes: number;
}

/**
 * An object of the original that the restored database does not have, which the copy back removes: written after the
 * restore target, most likely. In the engine's words: its kind and its name as the engine writes them.
 */
export interface RemovedObject {
  readonly database: string;
  readonly kind: string;
  readonly name: string;
}

/** A session of a client connected to the original, which the copy back does not start with. */
export interface ConnectedSession {
  readonly database: string;
  readonly account: string;
  /** The name the client gave itself, empty if none. */
  readonly application: string;
  /** Where it connects from, as the engine writes an address. */
  readonly client: string;
}

/**
 * A tool of the original's image which the copy back runs, of a release it refuses: one that a restored database
 * could make run commands. The remedy is an image that holds a later one.
 */
export interface OutdatedTool {
  /** Its name, in the engine's words. */
  readonly name: string;
  /** The release the image holds, as the tool writes it. */
  readonly release: string;
  /** The release from which the copy back takes it; one for each version of the engine when it cannot tell which. */
  readonly needed: string;
}

/** A database of the instance, with the versions of an add-on it holds on each side. */
export interface AddOnDatabase {
  readonly name: string;
  readonly restored: string;
  /** Undefined when the original does not hold the add-on there. */
  readonly original?: string;
}

/**
 * An add-on the databases hold with a version of its own, which the copy back loads only at the version the
 * original's image creates, on both sides: the databases where it is of another. The remedy is the same image on both
 * sides, then an update where it is older.
 */
export interface AddOnVersions {
  /** Its name, in the engine's words. */
  readonly name: string;
  /** The version the original's image creates; undefined when the image does not hold the add-on. */
  readonly created?: string;
  /** The statement that updates it in a database, in the engine's words. */
  readonly update: string;
  /** The databases the copy back would refuse, one already copied back included (`CopyBackCheck.alreadyCopied`). */
  readonly databases: readonly AddOnDatabase[];
}

/**
 * The name of the task of a copy-back check (`Engine.copyBackCheck`), whose output the caller reads from the job before
 * deleting it (`copyBackCheckJobName`), with {@link COPY_BACK_CHECK_LOG_LINES}.
 */
export const COPY_BACK_CHECK_TASK = "copy-back-check";

/**
 * How many lines of the check task's output to read: more than its report holds, which an engine bounds (the objects
 * removed, the sessions and the roles it prints, a few lines per database), the readiness of both databases included.
 */
export const COPY_BACK_CHECK_LOG_LINES = 5000;

/**
 * How much log a copy back writes per byte of the databases it loads, indexes included: 1.6, as the trial of the
 * large database measured it (ADR 0029: 17.1 GB of log for 10.77 GB, 1.59, PostgreSQL 18). The engine's rule of space
 * and the plan's announcement of a gap in protection both count the log with it.
 */
export const COPY_BACK_LOG_PER_BYTE = 1.6;

/** What the check of a copy back found, read from its task's output by the engine (`Engine.readCopyBackCheck`). */
export interface CopyBackCheck {
  /** The databases both instances have, which the copy back replaces one transaction each. */
  readonly databases: readonly CopiedDatabase[];
  /**
   * Databases both instances have that a copy back from this restored database already replaced, and whose objects
   * still equal its: after a copy back that failed part way, the copy back leaves them as they are, unless the person
   * asks to copy them again (`CopyBackExpectation.copyAgain`). Their rows are not compared: what was written in them
   * since the copy back that replaced them stays.
   */
  readonly alreadyCopied: readonly string[];
  /**
   * Roles the restored databases' objects name (owners, rights) that the original does not have, the first ones only:
   * the copy back would fail on them, and refuses them. A role dropped after the restore target, most likely.
   */
  readonly missingRoles: readonly string[];
  /** The tool of the original's image whose release the copy back refuses, undefined when it takes them. */
  readonly outdatedTool?: OutdatedTool;
  /** The add-on whose versions the copy back refuses, undefined when there is none. */
  readonly addOnVersions?: AddOnVersions;
  /** Databases of the restored instance the original does not have: the copy back refuses them. */
  readonly onlyRestored: readonly string[];
  /** Databases of the original the restored instance does not have: the copy back refuses them. */
  readonly onlyOriginal: readonly string[];
  /** The objects the copy back removes, the first ones only (`removedCount` says how many in all). */
  readonly removed: readonly RemovedObject[];
  readonly removedCount: number;
  /**
   * A digest of the databases, of every object the copy back removes and of the databases already copied back, which
   * the person confirms: the copy back checks it again before it removes anything, and stops if it changed.
   */
  readonly removedDigest: string;
  /** The same digest, for a copy back that copies every database again, the databases already copied back included. */
  readonly copyAgainDigest: string;
  /** Client sessions connected to the original. */
  readonly sessions: readonly ConnectedSession[];
  /**
   * The space free where the original keeps its data, undefined when the check could not read it, and what the copy
   * back needs there: the copy, the log the original may keep while it runs, and a margin.
   */
  readonly space: { readonly freeBytes?: number; readonly neededBytes: number };
  /** The entries of the lock table the copy back of the largest database takes, and how many the original has. */
  readonly locks: { readonly needed: number; readonly available: number };
  /** The most log the original keeps while it copies, by its settings; undefined when nothing bounds it. */
  readonly logBoundBytes?: number;
}

/** What the person confirmed of a check, which the copy back holds the original to before it changes anything. */
export interface CopyBackExpectation {
  /**
   * The digest of the objects the copy back removes (`CopyBackCheck.removedDigest`), or `CopyBackCheck.copyAgainDigest`
   * when it copies every database again.
   */
  readonly removedDigest: string;
  /** Copies every database, those already copied back from this restored database included. */
  readonly copyAgain?: boolean;
}

/** Thrown when a check's output holds no complete report: the task stopped before its end, or printed another one. */
export class UnreadableCheckError extends Error {
  constructor(message = "The output of the check holds no complete report.") {
    super(message);
    this.name = "UnreadableCheckError";
  }
}

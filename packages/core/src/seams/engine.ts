// The engine seam (docs/adr/0006-engine-seam.md): what the core needs from the database software a protected
// database runs. One implementation per engine; the core knows none of them. Log positions and lineages are opaque:
// the core stores them and asks the engine to order them, never reads them.

import type { CopyBackCheck, CopyBackExpectation } from "./copy-back.js";
import type { JobTask } from "./jobs.js";
import type { Secret, TimeRange } from "./values.js";
import type { WorkingSettingsReport } from "./working.js";

declare const logPositionBrand: unique symbol;
declare const lineageBrand: unique symbol;

/** A point in the transaction log, written by the engine as text. Only the engine compares two of them. */
export type LogPosition = string & { readonly [logPositionBrand]: true };

/**
 * The branch of history a database follows, inside which log positions compare. A restore or a switchover starts a
 * new one; a chain never spans two.
 */
export type Lineage = string & { readonly [lineageBrand]: true };

/** Marks a text written by an engine as a log position. For engines and fakes only. */
export function logPosition(text: string): LogPosition {
  if (text.length === 0) {
    throw new Error("A log position is not empty.");
  }
  return text as LogPosition;
}

/** Marks a text written by an engine as a lineage. For engines and fakes only. */
export function lineage(text: string): Lineage {
  if (text.length === 0) {
    throw new Error("A lineage is not empty.");
  }
  return text as Lineage;
}

/** How a backup holds the database: its files, or the statements that rebuild it. */
export type BackupForm = "physical" | "logical";

/** A full backup starts a chain; an incremental one holds what changed since the previous backup of its chain. */
export type BackupKind = "full" | "incremental";

/**
 * Where a restore does its work: in the data volume before the database's first start, the database then replaying
 * the log itself (`prepare-storage`); or through the network once an empty database has started, a client loading
 * the backup and replaying the log (`reload-started`).
 */
export type RestoreMode = "prepare-storage" | "reload-started";

/** Whether the database keeps its log until the agent has received it, which bounds what a capture outage costs. */
export type LogRetention = "held" | "not-held" | "unknown";

/** What an engine can do at a given version, which the core plans with. */
export interface EngineCapabilities {
  readonly backupForm: BackupForm;
  readonly incrementalBackups: boolean;
  readonly restoreMode: RestoreMode;
  readonly logRetention: LogRetention;
  /** Whether activation needs a restart of the database, after the person was warned. */
  readonly activationRestarts: boolean;
  /** Whether activation changes how applications reach the database, which the person must accept first. */
  readonly activationChangesNature: boolean;
  /** Whether a copy back replaces the original's content in a single transaction. */
  readonly atomicCopyBack: boolean;
}

/** A setting the database is started with, by name, in the engine's own vocabulary. */
export interface StartupSetting {
  readonly name: string;
  readonly value: string;
}

/**
 * A file the database needs, mounted by the platform at a path inside its container. A secret one (a key file) is
 * shown in a manual instruction by its path only.
 */
export interface DatabaseFile {
  readonly path: string;
  readonly content: string | Secret;
}

/** How a platform passes start-up settings to a database: as arguments, or as lines of a configuration file. */
export type SettingsChannel = "arguments" | "configuration-file";

/**
 * A variable of a database's environment, as the platform stores it: its name, which the platform may store unchecked,
 * and its value, which may hold a secret.
 */
export interface StartupVariable {
  readonly name: string;
  readonly value: Secret;
  /**
   * Why the platform cannot tell what the database's environment holds, when it cannot: a reference it does not
   * resolve, a value it cannot read. The engine refuses the start-up with this reason, which names no value.
   */
  readonly unread?: string;
}

/**
 * Start-up settings for a platform's channel: rendered by the engine, or as the platform reports a database's. In the
 * arguments channel, `command` is the program the platform runs in place of the image's entry point, word by word,
 * when the database has one of its own, its arguments following; the engine never renders one. `environment`, in
 * either channel, is the variables the platform gives the database's container besides its own, as a platform reports
 * them; the engine never renders it either.
 */
export type RenderedSettings = (
  | {
      readonly channel: "arguments";
      readonly command?: readonly string[];
      readonly arguments: readonly string[];
    }
  | { readonly channel: "configuration-file"; readonly lines: readonly string[] }
) & { readonly environment?: readonly StartupVariable[] };

/** What the start-up of a restored copy depends on besides the original's: where it runs, and on what. */
export interface CopyContext {
  /** The image the original runs, which the copy runs too. */
  readonly image: string;
  /** Where the original's container mounts its data volume, which the restore fills for the copy. */
  readonly dataPath: string;
}

/**
 * Thrown by an engine that cannot read the start-up settings of a database, such as a command of the user's own that
 * it does not understand, or one it cannot neutralize: a restored copy is then not created, rather than started with
 * settings that might run commands. Its message reaches the person, and never quotes an item of the start-up, which
 * may hold a secret.
 */
export class UnreadableStartupError extends Error {
  constructor(message = "The engine cannot read how the original database starts, so it cannot start a copy of it.") {
    super(message);
    this.name = "UnreadableStartupError";
  }
}

/**
 * The {@link UnreadableStartupError} of a database that runs an image whose entry point the engine does not know,
 * whatever its start-up settings: a restore waits for the database to run an image the engine reads, where the other
 * refusals wait for start-up settings it reads.
 */
export class UnreadableImageError extends UnreadableStartupError {
  constructor(message = "The engine does not know the entry point of the original database's image.") {
    super(message);
    this.name = "UnreadableImageError";
  }
}

/** What a database is told at activation. */
export type ActivationNotice = "restart" | "connection-strings";

/** What activating a database takes, as the engine states it. */
export interface Activation {
  readonly settings: readonly StartupSetting[];
  readonly files: readonly DatabaseFile[];
  /**
   * The tasks of the activation job: create the replication account, check its connection. Each first checks what
   * is already done, so that running them again changes nothing and exits with 0.
   */
  readonly tasks: readonly JobTask[];
  /** What the person is told and accepts before the procedure starts. */
  readonly notices: readonly ActivationNotice[];
}

/**
 * How a task or the agent reaches a database: its host on the platform's network, its port, an account and its
 * password. The tasks the engine writes receive it as variables, the password as a secret one.
 */
export interface DatabaseAccess {
  readonly host: string;
  readonly port: number;
  readonly account: string;
  readonly password: Secret;
}

/** An account of a database, without the way to reach it. */
export interface DatabaseAccount {
  readonly account: string;
  readonly password: Secret;
}

/** The database being activated, as the engine needs to know it. */
export interface ActivationRequest {
  readonly version: string;
  /** The database through its main account, with which the activation job creates the replication account. */
  readonly main: DatabaseAccess;
  /** The account the agent will connect with. */
  readonly replication: DatabaseAccount;
}

/** What the restore job gives the engine's tasks. */
export interface RestoreRequest {
  readonly version: string;
  /**
   * The versions of the engine that wrote the chains the restore reads (`RestoreSource.writtenBy`): the copy's image
   * runs a version that reads all of them, or the restore stops (`RestorePlan.imageCheck`).
   */
  readonly writtenBy: readonly string[];
  /** The minute to restore to, in UTC. */
  readonly target: Date;
  /** The restored database through its main account, for the tasks after its first start. */
  readonly database: DatabaseAccess;
  /** Where the database's own container mounts its data volume, which the tasks before the first start use too. */
  readonly dataPath: string;
  /**
   * The start-up the copy is created with (`restoredStartup`): where it moves the data directory within the data
   * volume, the restore fills that one.
   */
  readonly startup: RenderedSettings;
  /**
   * The names of the variables of the original's environment its copy's start-up leaves out, for the restore summary
   * to name: never their values.
   */
  readonly leftOut: readonly string[];
  /**
   * Where the job's work volume is mounted in every task that needs it: the core's tasks on the agent image leave
   * there the backups and segments they downloaded, checked and decrypted, for the engine's tasks to read.
   */
  readonly workPath: string;
  /** The backups of the chain to restore from, oldest first: the full one, then the incremental ones. */
  readonly backups: readonly StoredBackup[];
  /** The log segments to replay, in order, the last one possibly partial. */
  readonly segments: readonly StoredSegment[];
}

/** A backup the restore job downloaded, under its file name in the work volume. */
export interface StoredBackup {
  readonly file: string;
  readonly kind: BackupKind;
  readonly start: LogPosition;
  readonly end: LogPosition;
}

/** A log segment the restore job downloaded, under its file name in the work volume. */
export interface StoredSegment {
  readonly file: string;
  readonly start: LogPosition;
  readonly end: LogPosition;
  readonly complete: boolean;
}

/** When the tasks of a restore phase run: with the data volume before the first start, or through the network after. */
export type RestorePhaseTime = "before-start" | "after-start";

/** One phase of a restore: tasks of the restore job that run at the same moment. */
export interface RestorePhase {
  readonly when: RestorePhaseTime;
  readonly tasks: readonly JobTask[];
}

/** The engine's part of a restore, around the first start of the restored database. */
export interface RestorePlan {
  /**
   * A task on the database image, without volumes or network, that reads the version of the image's binaries and
   * fails, naming it and the highest of `writtenBy`, if it cannot restore the chains: another family, or an older
   * release of the family, whose binaries may not read the log a later one wrote. A later release of the family
   * restores. The first task of the restore's first job, before anything is downloaded or written.
   */
  readonly imageCheck: JobTask;
  readonly phases: readonly RestorePhase[];
  /**
   * The files the engine's tasks read in the work volume, each by its name at the volume's top: the lists that grow
   * with the chain. The restore gives them to its download, which writes them there before any of the engine's tasks
   * runs; a job's definition never carries them, since a platform passes it in a bounded command (docs/adr/0040).
   */
  readonly workFiles?: readonly WorkFile[];
}

/** A file of the work volume that a restore writes for the engine's tasks. */
export interface WorkFile {
  /** Its name at the volume's top: lower-case letters, digits and hyphens. */
  readonly name: string;
  readonly content: string;
}

/**
 * What a segment proves of the changes made, on the database's own clock, the clock of its transactions. The engine
 * sets these bounds from the time and the log position it reads from the database at regular intervals, with a small
 * margin, so that they hold on a quiet database too. Unlike a {@link TimeRange}, `start` may be absent.
 */
export interface ChangeTimes {
  /** Every change made before it is in the log up to the end of the segment. The restore window ends there. */
  readonly end: Date;
  /**
   * Every change made before it is in the log before the segment; at most `end`. Absent when the engine does not
   * prove it, as on the first segment after a restart of the agent, which may hold changes made long before `end`
   * while the marks before it are lost. No computation omits a segment by it: a restore replays every segment from
   * its backup on, whatever its `start`.
   */
  readonly start?: Date;
}

/**
 * Makes the change times of a segment, `start` left out when the engine does not prove it.
 *
 * @throws If an instant is not a valid date, or `start` is after `end`.
 */
export function changeTimes(end: Date, start?: Date): ChangeTimes {
  if (Number.isNaN(end.getTime()) || (start !== undefined && Number.isNaN(start.getTime()))) {
    throw new Error("Change times need valid instants.");
  }
  if (start !== undefined && end.getTime() < start.getTime()) {
    throw new Error("Change times cannot end before they start.");
  }
  return Object.freeze({
    end: new Date(end.getTime()),
    ...(start === undefined ? {} : { start: new Date(start.getTime()) }),
  });
}

/**
 * A segment of the transaction log as the capture gives it. A segment may be given again, under the same name and from
 * the same start: the current segment, still partial, each time it has grown or its change times have moved on (on a
 * quiet database, the same bytes with a later `changes.end`), then a last time once complete; and the segment that
 * holds the position a capture starts from, which that capture may give again from its start, but never in a version
 * that ends at or before that position.
 *
 * A version given again replaces the one before. When it proves no later `changes.end`, or carries no `changes`, as an
 * engine may give after a restart, the one before's `changes.end` still holds, since its log is still there: the core
 * keeps the latest `changes.end` of the versions of a segment.
 */
export interface Segment {
  /** The segment's name, unique within its lineage, the same for every version of the current segment. */
  readonly name: string;
  readonly lineage: Lineage;
  readonly start: LogPosition;
  readonly end: LogPosition;
  /** When the agent received the segment's first and last bytes so far: always known. */
  readonly received: TimeRange;
  /**
   * What the segment proves of the times of its changes. Absent when the engine cannot set them: the segment then
   * proves nothing of the times of its changes, and the restore window does not reach it (docs/adr/0010).
   */
  readonly changes?: ChangeTimes;
  /** Whether the segment is complete; a partial one is given again, longer, until it is. */
  readonly complete: boolean;
  readonly content: ReadableStream<Uint8Array>;
}

/**
 * Thrown by a capture whose database has left the lineage it captured, as a promotion, a restore or an upgrade makes
 * it do, once it has given what remains of that lineage: nothing more comes in it, and its last segment, given before,
 * may stay partial. The agent closes the chain and starts a new one in the database's new lineage.
 */
export class LineageEndedError extends Error {
  /** The lineage the capture followed, which has ended. */
  readonly lineage: Lineage;

  constructor(ended: Lineage, message = "The database has left the lineage the capture followed.") {
    super(message);
    this.name = "LineageEndedError";
    this.lineage = ended;
  }
}

/**
 * Thrown by a capture whose database dropped log it held for the agent, past its limit, once the capture has given
 * everything it still held: the log has a gap that nothing fills. The agent records the loss, clears what remains
 * (`Engine.clearLostLog`), then starts a capture without a position, and a new chain at the next full backup.
 */
export class LogLostError extends Error {
  constructor(message = "The database dropped log it held for the agent: the log has a gap.") {
    super(message);
    this.name = "LogLostError";
  }
}

/** A running capture of a database's log. */
export interface LogCapture {
  /**
   * The segments, in log order, as they arrive: the iteration waits for the database to write more.
   *
   * A capture starts from a position, or without one from the lineage the database follows: it gives, in order from
   * there, only segments of that lineage, never of an earlier or a later one. What it holds of an earlier lineage may
   * be dropped. A segment may be given again, never shorter than the position the capture started from (see
   * {@link Segment}).
   *
   * The iteration ends only when the capture stops. When the database leaves the lineage, the capture fails: with
   * {@link LineageEndedError} when it can tell, with another error otherwise, as when the database restarts. A capture
   * started again from a position of a lineage that has ended gives what remains of that lineage, then fails with
   * {@link LineageEndedError} naming it. So the agent always sees the end of a lineage: it starts a failed capture
   * again from the end of the last segment it stored, and starts on a new lineage only once it has closed the previous
   * one.
   *
   * When the database drops log it held for the agent, the capture gives everything it still holds, then fails with
   * {@link LogLostError}, and so does a capture started again until the agent clears the loss.
   *
   * A segment's content stays readable until the iteration is asked for the next segment, and not after: the capture
   * may then let the database drop it. Whoever iterates reads it to the end, and stores it, before asking for more.
   */
  readonly segments: AsyncIterable<Segment>;
  /** Stops the capture, keeping what the database holds for the agent, and ends the iteration. */
  stop(): Promise<void>;
}

/** Where a backup starts and ends in the log and in time, known once its stream has been read to the end. */
export interface BackupBounds {
  readonly kind: BackupKind;
  readonly lineage: Lineage;
  readonly engineVersion: string;
  /**
   * The position the backup starts from, its own checkpoint: the log from there to `end` makes it consistent. An
   * incremental backup's start is its own, after the previous backup's end, not that end.
   */
  readonly start: LogPosition;
  /** The position the backup is consistent at. */
  readonly end: LogPosition;
  /** When the backup started and ended. */
  readonly times: TimeRange;
  /**
   * What the next incremental backup builds on, opaque to the core and stored encrypted in the chain next to the
   * backup (for instance a manifest of the backup's files). Absent when the engine takes no incremental backups.
   */
  readonly basis?: Uint8Array;
}

/** A backup being taken: its bytes, then what is known of it once they have all been read. */
export interface Backup {
  readonly kind: BackupKind;
  readonly form: BackupForm;
  readonly content: ReadableStream<Uint8Array>;
  /** Settles once the content has been read to the end; rejects if the backup failed. */
  readonly bounds: Promise<BackupBounds>;
}

/**
 * Something the engine notes of a database without stopping a procedure, which the interface shows with its remedy:
 * a code it translates, with its values.
 */
export interface DatabaseNote {
  /**
   * A setting that runs a command to give a secret is set in a configuration file of the database: a restore
   * neutralizes the files it restores, so a restored copy would start without it. Passed at start-up instead, it is
   * kept.
   */
  readonly code: "secret-command-in-file";
  /** The setting, by its name in the engine. */
  readonly setting: string;
}

/** A task that raises a note when it exits with 1, and stops nothing: 0 says there is nothing to note. */
export interface NoteTask {
  readonly task: JobTask;
  readonly note: DatabaseNote;
}

/**
 * The engine port. Its descriptions have no side effect and run in the interface, which plans procedures with them;
 * its effects run in the agent. The tasks it writes run in jobs, on the agent image or on the database image, and
 * reach a database only through the access they are given.
 */
export interface Engine {
  /** The engine's neutral name, recorded with each chain. */
  readonly name: string;

  /** Whether Pitrus supports this version of the engine, as the engine reports it. */
  supports(version: string): boolean;

  /**
   * The family of a supported version: versions of one family write the same backups and the same log, so that a
   * chain goes on from one to another, and a backup restores on any of them. A change of family starts a new chain.
   *
   * @throws If the version is not supported.
   */
  versionFamily(version: string): string;

  /**
   * What the engine can do at a version.
   *
   * @throws If the version is not supported.
   */
  capabilities(version: string): EngineCapabilities;

  /** What activating a database takes: its settings, its files, the activation job's tasks and the notices. */
  activation(request: ActivationRequest): Activation;

  /** The start-up settings, written for a platform's channel. */
  renderSettings(settings: readonly StartupSetting[], channel: SettingsChannel): RenderedSettings;

  /**
   * The task that reads the settings in effect in the running database and exits with 0 only if they match, with
   * another code otherwise, which is an answer, not a failure. It closes activation and every restart, and lets a
   * resumed procedure skip what is already in effect. A setting counts as in effect only where something sets it (the
   * start-up, a configuration), never when it holds the engine's default: a check after deactivation removed the
   * settings then answers no even where an activation setting equals its default.
   */
  checkSettings(database: DatabaseAccess, settings: readonly StartupSetting[]): JobTask;

  /**
   * The task that reads the version the running database reports and exits with 0 only if it is of the family of
   * `version`, the one the person chose, with another code otherwise: activation runs it before anything, so that a
   * database is never tracked under the version of another family.
   *
   * @throws If the version is not supported.
   */
  checkVersion(database: DatabaseAccess, version: string): JobTask;

  /**
   * The tasks that look, before activation, for what a restore of the database would lose and the person can change
   * beforehand, each raising its note. Their names are unique among them.
   */
  activationNotes(database: DatabaseAccess): readonly NoteTask[];

  /**
   * The engine's phases of a restore: before the first start, with the data volume and the work volume, and after
   * it, through the network and with the work volume. Settings that run commands are neutralized in them.
   */
  restore(request: RestoreRequest): RestorePlan;

  /**
   * The start-up settings a restored copy is created with, from the original's as the platform reports them
   * (`DatabaseDetails.startup`), in the same channel: everything that makes the original run, its environment
   * included, but the settings and variables that run commands or load code, neutralized, since a setting passed at
   * start-up overrides the files the restore neutralizes, and those the restore keeps off for good left to the
   * restore's own files.
   *
   * @throws {@link UnreadableImageError} If the copy's image is one whose entry point it does not know, whatever the
   *   start-up.
   * @throws {@link UnreadableStartupError} If it cannot read them, such as a command of the user's own, or cannot
   *   neutralize them, such as a data directory outside the volume the restore fills: never copied as they are.
   */
  restoredStartup(original: RenderedSettings, copy: CopyContext): RenderedSettings;

  /**
   * The task that checks a copy back before the person confirms it, on the original's server: whether both instances
   * have the same databases, what of the original the restored database does not have, the client sessions connected
   * to the original, the space free where its data lies, read in the work volume mounted at `workPath`, the room of
   * its lock table, and whatever else the copy would refuse: the release of a tool, the versions of an add-on. It runs
   * on the image the copy runs on, changes nothing, and succeeds whatever it finds: `readCopyBackCheck` reads its
   * output. The task is named `COPY_BACK_CHECK_TASK`, and its output fits in `COPY_BACK_CHECK_LOG_LINES` lines.
   */
  copyBackCheck(restored: DatabaseAccess, original: DatabaseAccess, workPath: string): JobTask;

  /**
   * Reads the output of the check task (`copyBackCheck`).
   *
   * @throws {@link UnreadableCheckError} If the output holds no complete report.
   */
  readCopyBackCheck(output: readonly string[]): CopyBackCheck;

  /**
   * The tasks of the copy-back job, from the restored database into the original, which each database of the
   * original replaced in one transaction when the engine can (`atomicCopyBack`): what the restored database does not
   * have removed with it. They first check again, and change nothing if a client is connected to the original or if
   * the databases, the objects removed or the databases already copied back are no longer those confirmed, or if a
   * tool or an add-on is of a version they refuse; the space and the lock table, the plan refused beforehand. A
   * database a copy back from the same restored database already replaced, whose objects still equal its, is left as it
   * is (`CopyBackCheck.alreadyCopied`), so that a copy back that failed part way resumes, unless `expected.copyAgain`:
   * its rows are not compared. A database whose copy fails is left as it was, and the copy stops there. What the copy
   * back keeps to resume by, it removes once every database holds its copy, and fails if it cannot.
   */
  copyBack(restored: DatabaseAccess, original: DatabaseAccess, expected: CopyBackExpectation): readonly JobTask[];

  /**
   * The tasks that remove from the original what a copy back from the restored database at `restoredHost` keeps to
   * resume by, when that copy back is abandoned: a later copy back from it then copies every database again. They
   * need only the original, and leave what a copy back from another restored database keeps.
   */
  copyBackMarksCleared(restoredHost: string, original: DatabaseAccess): readonly JobTask[];

  /** The task that lists the tables of a restored database and counts their rows, for the restore summary. */
  restoreSummary(database: DatabaseAccess): JobTask;

  /** The task that waits until a database answers. */
  waitUntilReady(database: DatabaseAccess): JobTask;

  /**
   * Orders two positions of the same lineage: negative if `a` comes first, zero if equal, positive otherwise.
   *
   * @throws If a position is not one this engine writes, or the two are of different lineages.
   */
  compare(a: LogPosition, b: LogPosition): number;

  /** Whether a segment that starts at `start` follows, with no gap, a segment that ends at `end`. */
  continues(end: LogPosition, start: LogPosition): boolean;

  /** Starts capturing the log of a database, from a position or from where the database's retention allows. */
  capture(database: DatabaseAccess, from?: LogPosition): LogCapture;

  /**
   * The piece of a version of the current segment that follows `from` (docs/adr/0062): from `content`, the whole
   * content of a version the capture gave, which holds the segment from `start`, what it holds after `from`, in the
   * engine's format, such that the content of an earlier version that ends at `from`, followed by the piece, is read by
   * a restore as this version. At the version's end, the piece holds no change. It computes without side effects.
   *
   * @throws If `from` is not between `start` and the version's end, or the content is not one the capture gives.
   */
  segmentPiece(content: Uint8Array, start: LogPosition, from: LogPosition): Promise<Uint8Array>;

  /** Takes a backup of a database. An incremental backup needs the bounds of the previous backup of its chain. */
  backup(database: DatabaseAccess, kind: BackupKind, previous?: BackupBounds): Backup;

  /** Whether the database answers. */
  ready(database: DatabaseAccess): Promise<boolean>;

  /** Stops making the database hold log for the agent, before the agent abandons it. */
  release(database: DatabaseAccess): Promise<void>;

  /**
   * How many bytes of log the database holds for the agent (its retained log), or undefined when it does not tell, as
   * before the first capture or on an engine that holds none.
   */
  retainedLog(database: DatabaseAccess): Promise<number | undefined>;

  /**
   * Clears what remains after a capture failed with {@link LogLostError}: what the database held for the agent and what
   * the engine kept of it, so that the next capture, started without a position, starts from what the database holds
   * now. Called again, it changes nothing more. The capture must be stopped first.
   */
  clearLostLog(database: DatabaseAccess): Promise<void>;

  /**
   * The start-up settings a restored copy takes back from its original when it becomes the working database, after a
   * repoint (docs/adr/0036): from the original's start-up as the platform reports it now, those the copy's start-up
   * left out because the restore keeps them off (archiving, logical replication, scheduled jobs, libraries that act
   * outside), to add after the copy's own, in the same channel, where the last of a setting wins. Never one that waits
   * for the original's standbys or reads a file the restore neutralized, nor one that loads code from a path. Empty
   * when the original's start-up sets none of them.
   *
   * @throws {@link UnreadableStartupError} If the engine does not read the original's start-up, as `restoredStartup`.
   */
  workingStartup(original: RenderedSettings): RenderedSettings;

  /**
   * The task that gives a restored copy back, in its own settings files, the settings the restore kept off for good,
   * from the original as it runs (docs/adr/0036): the value the original runs with, or the default where the
   * original keeps it. It first disables the copy's subscriptions, and refuses, writing nothing, a library missing
   * from the copy's image or given by a path, and a copy that refuses changes of its settings. It reloads nothing: a
   * restart follows. It never prints a value, which may hold a secret, and never writes back a line of the backup's
   * files. Run again, it writes the same.
   */
  workingSettings(copy: DatabaseAccess, original: DatabaseAccess): JobTask;

  /**
   * Reads the output of the task of `workingSettings`.
   *
   * @throws {@link UnreadableWorkingSettingsError} If the output holds no complete report.
   */
  readWorkingSettings(output: readonly string[]): WorkingSettingsReport;
}

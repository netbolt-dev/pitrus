// What the engine says when a restored copy becomes the working database, after a repoint (docs/adr/0036): the
// settings the restore kept off for good, given back from the original as it runs, and what never comes back. The
// engine's job task prints its report; the engine reads it into these neutral values, which the interface shows and
// the audit log keeps. Names of settings are the engine's own words; reasons and refusals are codes the interface
// translates.

/** Why a setting the restore kept off never comes back to a working database. */
export type KeptOffReason =
  /** It makes the database wait for standbys that follow the original, not the copy: every commit would wait. */
  | "waits-for-standbys"
  /** It runs a command that gives a secret, disabled in the backup's files: a backup never makes a command run. */
  | "gives-secret-by-command"
  /** It reads a file the restore brought back from a backup and disabled. */
  | "reads-restored-file";

/** Why the engine refuses to give the settings back: nothing is written, and the person has a remedy. */
export type WorkingRefusalCode =
  /** A library the original loads is not installed in the image the copy runs. */
  | "library-missing"
  /** A library the original loads is given by a path, which could name a file the restore brought back. */
  | "library-by-path"
  /** The copy refuses changes of its settings files (`ALTER SYSTEM` turned off, in PostgreSQL). */
  | "settings-locked";

/** A refusal, with the name it concerns when it has one, such as a library. */
export interface WorkingRefusal {
  readonly code: WorkingRefusalCode;
  readonly name?: string;
}

/** What the engine's task found and did, read from its output (`Engine.readWorkingSettings`). Names only, no value. */
export interface WorkingSettingsReport {
  /** The settings written into the copy's own settings, from the original's value, or back to their default. */
  readonly givenBack: readonly string[];
  /** The settings that stay as the restore left them, each with why. */
  readonly keptOff: readonly { readonly setting: string; readonly reason: KeptOffReason }[];
  /**
   * The subscriptions of the copy disabled before its logical replication comes back: the publisher's position went
   * past the restore target, and the copy would miss what the original applied in between.
   */
  readonly subscriptionsDisabled: readonly { readonly database: string; readonly subscription: string }[];
  /** Why the task wrote nothing; empty when it went to its end. */
  readonly refused: readonly WorkingRefusal[];
}

/** Thrown when the output of the task holds no complete report: it stopped before its end, or printed another one. */
export class UnreadableWorkingSettingsError extends Error {
  constructor(message = "The output of the task that gives the settings back holds no complete report.") {
    super(message);
    this.name = "UnreadableWorkingSettingsError";
  }
}

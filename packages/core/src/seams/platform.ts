// The platform seam (docs/adr/0005-platform-seam.md): what the core needs from the self-hosted platform that runs
// the databases. A procedure is a list of steps, each an intent the platform observes, applies with a key, or
// describes to a person in manual mode. The core knows no platform.

import type { DatabaseFile, RenderedSettings, SettingsChannel } from "./engine.js";
import type { JobTask, TaskVariable } from "./jobs.js";
import type { ResourceName, Secret } from "./values.js";

declare const databaseRefBrand: unique symbol;
declare const serverRefBrand: unique symbol;
declare const placeRefBrand: unique symbol;

/** The platform's own reference to a database, given and read back by its adapter. Opaque to the core. */
export type DatabaseRef = string & { readonly [databaseRefBrand]: true };

/** The platform's own reference to a server, given and read back by its adapter. Opaque to the core. */
export type ServerRef = string & { readonly [serverRefBrand]: true };

/**
 * The platform's own reference to a place, where it shows databases and services (a project, an environment), given
 * and read back by its adapter. Opaque to the core.
 */
export type PlaceRef = string & { readonly [placeRefBrand]: true };

/** Marks a platform's identifier as a database reference. For adapters and fakes only. */
export function databaseRef(text: string): DatabaseRef {
  if (text.length === 0) {
    throw new Error("A database reference is not empty.");
  }
  return text as DatabaseRef;
}

/** Marks a platform's identifier as a server reference. For adapters and fakes only. */
export function serverRef(text: string): ServerRef {
  if (text.length === 0) {
    throw new Error("A server reference is not empty.");
  }
  return text as ServerRef;
}

/** Marks a platform's identifier as a place reference. For adapters and fakes only. */
export function placeRef(text: string): PlaceRef {
  if (text.length === 0) {
    throw new Error("A place reference is not empty.");
  }
  return text as PlaceRef;
}

/**
 * A database a step acts on: one the platform already knows by its reference, or one a step of the same procedure
 * creates under a name, whose reference may not be recorded yet.
 */
export type DatabaseHandle = { readonly ref: DatabaseRef } | { readonly name: ResourceName };

/** The key under which the shell records what it knows of a database a step names: its reference, or its name. */
export function handleKey(handle: DatabaseHandle): string {
  return "ref" in handle ? `ref:${handle.ref}` : `name:${handle.name}`;
}

/** A database as the platform lists it. */
export interface DatabaseSummary {
  readonly ref: DatabaseRef;
  readonly name: string;
  /** The engine's neutral name, as the platform tells it. */
  readonly engine: string;
  /** The database image, with its tag. */
  readonly image: string;
  /** The server it runs on: its jobs, a copy of it and the agent that backs it up go on that server too. */
  readonly server: ServerRef;
  /**
   * The name the platform shows that server by, to display only. Absent for the server that runs the platform itself
   * when the platform shows it without a name.
   */
  readonly serverName?: string;
  /** Where the platform shows the database, from the widest group to the narrowest: names to display only. */
  readonly place: readonly string[];
  /** The reference of that place, where a service can be put next to the database, if the platform has one. */
  readonly placeRef?: PlaceRef;
}

/** Whether a database runs. */
export type DatabaseStatus = "running" | "stopped" | "starting" | "failed" | "never-started";

/** A database as the platform describes it in full. */
export interface DatabaseDetails extends DatabaseSummary {
  /** The host name other containers reach it by, on the platform's network. */
  readonly host: string;
  /** The port it listens on, on that network. */
  readonly port: number;
  readonly mainUser: string;
  /** The main password, when the key may read it. */
  readonly mainPassword?: Secret;
  /**
   * The start-up settings the platform stores for it, in the form of its channel, the user's own included: its own
   * command when it has one, in place of its image's, and its arguments; or the lines of its configuration file. Not
   * necessarily in effect. Whatever the platform runs the database with is reported, so that the engine sees every
   * setting a restored copy would start with.
   */
  readonly startup: RenderedSettings;
  /** The files mounted into it. */
  readonly files: readonly DatabaseFile[];
  /** The names of its data volumes. */
  readonly dataVolumes: readonly string[];
  /** Where its container mounts its data volume, which depends on the image (and changes with some versions). */
  readonly dataPath: string;
  readonly status: DatabaseStatus;
  /**
   * Whether the database joins the platform's network, by which jobs and the agent reach it. A restored copy takes
   * the original's networks: the copy of a detached original is detached too. Absent when the adapter cannot tell.
   */
  readonly onPlatformNetwork?: boolean;
}

/** The state of one task of a job. */
export type TaskState =
  | { readonly state: "waiting" }
  | { readonly state: "running" }
  | { readonly state: "exited"; readonly exitCode: number }
  | { readonly state: "stopped-without-result" };

/** A job as the platform shows it. */
export interface JobReport {
  readonly name: ResourceName;
  readonly tasks: Readonly<Record<string, TaskState>>;
}

/** A job: tasks deployed together as one short-lived service, next to a database. */
export interface JobDefinition {
  readonly name: ResourceName;
  /** The database the job is for: its tasks on the database image use its image, and run on its server. */
  readonly database: DatabaseHandle;
  /** The agent image, with its tag, for the tasks that run on it. */
  readonly agentImage: string;
  /** The tasks. If one has a `workPath`, the job has a work volume, created with it and deleted with it. */
  readonly tasks: readonly JobTask[];
}

/** The agent's service on a server. */
export interface AgentDefinition {
  readonly name: ResourceName;
  readonly server: ServerRef;
  /**
   * The place the agent's service is put in, on that server. Absent: the adapter's own choice (for instance a place
   * it was set up with).
   */
  readonly placeRef?: PlaceRef;
  /** The agent image, with its tag. */
  readonly image: string;
  /** The agent's settings, as its environment variables, secrets included. */
  readonly settings: readonly TaskVariable[];
}

/** One step of a procedure, as an intent the platform translates. Nothing in it is a notion of a given platform. */
export type PlatformStep =
  | {
      /** Make a database carry these files and start-up settings, or no longer carry them. Effective at restart. */
      readonly kind: "configure-database";
      readonly database: DatabaseHandle;
      /** The settings, rendered by the engine for the platform's channel. */
      readonly rendered: RenderedSettings;
      readonly files: readonly DatabaseFile[];
      readonly presence: "present" | "absent";
    }
  | {
      /** Restart a database so that its settings take effect, after the person was warned. */
      readonly kind: "restart-database";
      readonly database: DatabaseHandle;
    }
  | {
      /**
       * Create a database under this name next to another one: same server and place, image, main user and password,
       * running settings and files. Not started: its data volumes can be filled before its first start.
       */
      readonly kind: "create-database";
      readonly name: ResourceName;
      readonly like: DatabaseRef;
      /**
       * The start-up settings the copy is created with, in place of the original's: the engine derives them from the
       * original's, its settings that run commands neutralized (`Engine.restoredStartup`), since a setting passed at
       * start-up overrides the files the engine neutralizes. In the platform's channel. Absent: the original's, as
       * they are, which a restore never asks for.
       */
      readonly startup?: RenderedSettings;
      /** The image the copy runs, in place of the original's. Absent: the original's. */
      readonly image?: string;
    }
  | {
      /** Start a created database for the first time. */
      readonly kind: "start-database";
      readonly database: DatabaseHandle;
    }
  | {
      /**
       * Deploy a job and run its tasks to their end. Its instruction tells the person how to see whether the job
       * already ran, and that running it again repeats no finished task, which gives its result again.
       */
      readonly kind: "run-job";
      readonly job: JobDefinition;
    }
  | {
      /** Delete a job with its variables and its work volume, never a database's data volume. */
      readonly kind: "delete-job";
      readonly name: ResourceName;
      /**
       * The server the job runs on, its database's: where what a deletion left is looked for, even once the job is
       * gone. A job of that name on another server blocks the step (`name-taken`).
       */
      readonly server: ServerRef;
    }
  | {
      /** Create or update the agent's service with its settings, and redeploy it. */
      readonly kind: "deploy-agent";
      readonly agent: AgentDefinition;
      /**
       * Set when the step replaces the version of a service already there, for its instruction by hand to say so: what
       * the platform is asked for is the same.
       */
      readonly replaces?: true;
    }
  | {
      /** Delete the agent's service, once it tracks no database. */
      readonly kind: "delete-agent";
      readonly name: ResourceName;
      /** The agent's server, as for `delete-job`. */
      readonly server: ServerRef;
    }
  | {
      /** Delete a restored database and its data volumes. */
      readonly kind: "delete-database";
      readonly database: DatabaseHandle;
    }
  | {
      /**
       * Stop a database, its data and settings kept: the original a repoint leaves, once the agent released it, so that
       * it no longer runs its scheduled jobs, subscriptions and archiving beside the working database (docs/adr/0036).
       * Done when the platform reports it stopped.
       */
      readonly kind: "stop-database";
      readonly database: DatabaseHandle;
    };

/** The kinds of steps. */
export type PlatformStepKind = PlatformStep["kind"];

/**
 * A part of a step that an adapter applies on its own, which `observe` reports as remaining. A closed list of codes,
 * which the interface translates: no adapter's words.
 */
export type StepPart =
  | "create"
  | "copy-settings"
  | "copy-files"
  | "files"
  | "settings"
  | "restart"
  | "start"
  | "deploy"
  | "run"
  | "redeploy"
  | "delete"
  | "stop";

/**
 * A running setting of an original that the platform could not give a database it created, which the person is told
 * of instead of it being left out silently. A closed list of codes, which the interface translates.
 */
export type NotCopiedSetting =
  /** The size of the shared memory of the database's container. */
  | "shared-memory-size"
  /** Where the container's own logs go. */
  | "container-log-driver";

/**
 * What a step produced, from `apply`, from `observe` when it finds the step done, or from the person in manual mode.
 * Each step fills the fields it is about.
 */
export interface StepOutcome {
  /** The reference of a database the step created or acted on. */
  readonly database?: DatabaseRef;
  /** The data volumes of a created database. */
  readonly dataVolumes?: readonly string[];
  /** The host name of a created database. */
  readonly host?: string;
  /** The image of a created database. */
  readonly image?: string;
  /** The report of a job that ran. */
  readonly job?: JobReport;
  /** The running settings of the original that a created database could not be given. */
  readonly notCopied?: readonly NotCopiedSetting[];
}

/** Why a step must not go on. */
export type BlockReason =
  /** A resource carries the step's name, but Pitrus did not create it. */
  | "name-taken"
  /** The data volume to fill already holds data. */
  | "volume-not-empty"
  /** The database or the server the step acts on is not there, or the key does not see it. */
  | "not-found"
  /** A task of the job exited with another code than 0, or stopped without a result. */
  | "job-failed"
  /** The step would delete a resource that Pitrus did not create, such as an original database. */
  | "not-created-by-pitrus";

/** What the platform finds before a step is applied. */
export type Observation =
  | { readonly state: "done"; readonly outcome: StepOutcome }
  | {
      readonly state: "pending";
      /** The parts of the step that remain, to show and to hand back to `apply`. */
      readonly remaining: readonly StepPart[];
    }
  | {
      readonly state: "blocked";
      readonly reason: BlockReason;
      /**
       * The resource in cause, by the name the platform shows it, when the platform knows it: the service that carries
       * the step's name, the volume that holds data, the database not found. For the person to find it; never a
       * secret.
       */
      readonly resource?: string;
      /**
       * For a job that ran, its report: a task's exit code is then an answer the plan reads (a check of the settings
       * that exits with 1 says they are not in effect), not only a failure.
       */
      readonly job?: JobReport;
    }
  | { readonly state: "unknown" };

/** A pending observation: what remains of a step. */
export type Pending = Extract<Observation, { readonly state: "pending" }>;

/**
 * What `apply` takes: what `observe` found remaining, or `unknown` when the platform cannot tell, in which case the
 * whole step is applied (a restart).
 */
export type Applicable = Pending | Extract<Observation, { readonly state: "unknown" }>;

/** A file the person pastes or mounts, in a manual instruction. A secret one is shown by its name only. */
export interface InstructionFile {
  readonly name: string;
  readonly content: string | Secret;
}

/**
 * What the shell knows of a database a step names, from the outcomes of earlier steps or from what the person entered,
 * which a manual instruction needs: without a key, Pitrus reads nothing on the platform.
 */
export interface KnownDatabase {
  readonly ref?: DatabaseRef;
  readonly image?: string;
  readonly host?: string;
  readonly dataVolumes?: readonly string[];
  readonly dataPath?: string;
  readonly server?: ServerRef;
}

/** What the shell knows of the databases, by {@link handleKey}. */
export type KnownDatabases = Readonly<Record<string, KnownDatabase>>;

/**
 * What the person is shown for a step in manual mode. Its text is a message the interface translates, with its
 * values; a secret value or file is a {@link Secret}, which the interface shows only on request and never logs.
 */
export interface ManualInstruction {
  /** The key of the translated message. */
  readonly message: string;
  readonly values: Readonly<Record<string, string | Secret>>;
  readonly files: readonly InstructionFile[];
  /** The values the person reads on the platform and enters back, which the shell records as the step's outcome. */
  readonly asks: readonly (keyof StepOutcome)[];
  /**
   * What the instruction lacks, of the facts of a database it names, because no earlier step gave it: the shell asks
   * the person for it first, then describes the step again.
   */
  readonly missing: readonly (keyof KnownDatabase)[];
}

/** How a platform carries what the engine needs. */
export interface PlatformCapabilities {
  readonly settingsChannel: SettingsChannel;
}

/** A server other than the platform's own, as the platform lists it. */
export interface ServerSummary {
  readonly ref: ServerRef;
  /** The name the platform shows it by. Two servers may carry the same name. */
  readonly name: string;
}

/**
 * The release of the platform a session reaches, and whether its adapter was verified against it. A release the
 * adapter does not support is not refused: the person is warned before acting (architecture, section 7).
 */
export interface PlatformRelease {
  /** The release, as the platform names it. */
  readonly name: string;
  readonly supported: boolean;
}

/**
 * What came of a rename: done, or why nothing changed. The key does not see the database; Pitrus created it, and finds
 * it by its name; or the platform kept the former name without an error.
 */
export type RenameOutcome = "renamed" | "unseen" | "created-by-pitrus" | "not-taken";

/**
 * How the change of the image Pitrus itself runs on ended, seen by the process it was to replace. The platform says it
 * deployed the new image, although this process still runs; the deployment failed, and the service has its former
 * definition back; or the platform did not say in time.
 */
export type OwnImageEnd = "deployed" | "failed" | "late";

/**
 * What came of asking the platform to run Pitrus itself on another image. Asked: the platform replaces this process,
 * which learns how it ended only if it is still there. Otherwise nothing changed: the key does not see the service this
 * process runs in; the platform holds no definition of it in which the image can be changed alone; or the platform kept
 * the former definition without an error.
 */
export type OwnImageUpdate =
  | { readonly state: "asked"; readonly ended: Promise<OwnImageEnd> }
  | { readonly state: "unseen" | "not-editable" | "not-taken" };

/** What a session with the platform can do, with a platform API key. */
export interface PlatformSession {
  /** The release of the platform, and whether the adapter supports it. */
  release(): Promise<PlatformRelease>;

  /** The databases the key sees. */
  listDatabases(): Promise<readonly DatabaseSummary[]>;

  /**
   * The servers other than the platform's own that the key may put services on, with their names. Empty when the
   * platform does not tell: nothing is then matched by its name alone.
   */
  listServers(): Promise<readonly ServerSummary[]>;

  /** A database in full, or `undefined` if the key does not see it. */
  readDatabase(database: DatabaseHandle): Promise<DatabaseDetails | undefined>;

  /** The last lines of a database's own logs. */
  readDatabaseLogs(database: DatabaseHandle, lines: number): Promise<readonly string[]>;

  /**
   * Changes the name the platform shows a database by, and nothing else: its host name, its settings and its data stay,
   * and nothing restarts (docs/adr/0056). Not a step of a procedure: a single write, which a second call repeats without
   * effect, read back before it answers.
   */
  renameDatabase(database: DatabaseRef, name: string): Promise<RenameOutcome>;

  /**
   * Has the platform run Pitrus's own service on another image of the same repository, and nothing else of it changed
   * (docs/adr/0058). `container`: the identifier of the container this process runs in, by which the platform finds the
   * service, whatever its name. Not a step of a procedure: the platform replaces the process that asks, so nothing is
   * left to resume; a deployment that fails leaves the process, which puts the former definition back.
   */
  updateOwnImage(container: string, image: string): Promise<OwnImageUpdate>;

  /** A job's tasks and their states, or `undefined` if there is no job of that name. */
  readJob(name: ResourceName): Promise<JobReport | undefined>;

  /** The last lines of the logs of one task of a job, the result line last. */
  readJobLogs(name: ResourceName, task: string, lines: number): Promise<readonly string[]>;

  /**
   * Reads what is already done of a step. Changes nothing. `created` gives what an earlier `apply` of the same step
   * reported it created (`onCreated`), which the shell kept: a resource the key no longer sees is then refused by
   * the platform, never created a second time. Meant for the step a procedure is at: a step already
   * finished may observe differently once later steps ran (a deleted job is no longer done), which is why the shell
   * keeps a lasting record of the steps it finished and observes only the current one.
   */
  observe(step: PlatformStep, created?: readonly string[]): Promise<Observation>;

  /**
   * Does what `observe` found remaining of a step, or all of it when `observe` could not tell, and returns what the
   * step produced. Makes no decision of its own: call it only with what `observe` just returned for the same step,
   * never after `done` or `blocked`. Each resource it creates is reported to `onCreated`, by a reference of the
   * platform's own, once the platform answered and before anything else is done with it: the shell keeps it before
   * the step goes on.
   */
  apply(
    step: PlatformStep,
    observed: Applicable,
    onCreated?: (resource: string) => Promise<void>,
  ): Promise<StepOutcome>;
}

/** The platform port. Without credentials it only describes steps; with a key it opens a session. */
export interface Platform {
  /** The platform's neutral name. */
  readonly name: string;
  readonly capabilities: PlatformCapabilities;

  /** The instructions a person follows to apply a step by hand, with what the shell knows so far. No side effect. */
  describe(step: PlatformStep, known: KnownDatabases): ManualInstruction;

  /**
   * In manual mode, the reference of a database from the identifier the platform's screens show for it: the same
   * reference a session lists it under, so that both modes protect it once. `undefined` if the text is not one.
   */
  databaseRefShown(identifier: string): DatabaseRef | undefined;

  /**
   * In manual mode, the reference of a server from the name the platform's screens show it by, which the person
   * enters: the platform's own server when the name is empty, under the reference a session lists it under. A named
   * server's reference is not the one a session lists: {@link Platform.serverNameIn} reads the name back, to match
   * the two (docs/adr/0027).
   */
  serverRefShown(name: string): ServerRef;

  /** The name inside a reference {@link Platform.serverRefShown} formed for a named server, else `undefined`. */
  serverNameIn(server: ServerRef): string | undefined;

  /** Opens a session with a platform API key, for the time of a procedure. */
  open(apiKey: Secret): PlatformSession;
}

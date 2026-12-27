// A platform in memory, for the tests of the core and of the programs (docs/adr/0005-platform-seam.md). It keeps
// databases, jobs and agents in maps, applies each step in parts, and can be told to stop in the middle of a step,
// so that a test interrupts a procedure at any point and resumes it.
//
// It runs no container. A task's script is read line by line, in a small subset of the POSIX shell that the contract
// of the platform uses (see `#runScript`); a line outside it is an error of the test, never a silent exit code. A
// `pitrus-fake` line is handed to the fake engine, which must be linked: the platform then makes a database's stored
// settings take effect in the engine at each start or restart, so that the engine's check of the settings answers as
// a real one would. A `pitrus-agent` line, a command of the agent program, is handed to the test's own handler.

import type { DatabaseFile, RenderedSettings, SettingsChannel } from "../seams/engine.js";
import { JOB_RESULT_MARKER, type JobTask, type TaskVariable } from "../seams/jobs.js";
import {
  type AgentDefinition,
  type Applicable,
  type BlockReason,
  type DatabaseDetails,
  type DatabaseHandle,
  type DatabaseRef,
  databaseRef,
  type DatabaseStatus,
  type DatabaseSummary,
  handleKey,
  type InstructionFile,
  type JobDefinition,
  type JobReport,
  type KnownDatabase,
  type KnownDatabases,
  type ManualInstruction,
  type NotCopiedSetting,
  type Observation,
  type OwnImageEnd,
  type OwnImageUpdate,
  type Pending,
  type PlaceRef,
  placeRef,
  type Platform,
  type PlatformCapabilities,
  type PlatformRelease,
  type PlatformSession,
  type PlatformStep,
  type ServerRef,
  serverRef,
  type StepOutcome,
  type StepPart,
  type TaskState,
} from "../seams/platform.js";
import { type ResourceName, Secret } from "../seams/values.js";
import type { FakeEngine } from "./fake-engine.js";

/** Thrown by the fake platform when a test told it to stop in the middle of a step. */
export class FakeInterruption extends Error {
  constructor() {
    super("The fake platform stopped in the middle of a step, as the test asked.");
    this.name = "FakeInterruption";
  }
}

/** A database of the fake platform, as a test sees and changes it. */
export interface FakeDatabase {
  readonly ref: DatabaseRef;
  name: string;
  readonly engine: string;
  readonly image: string;
  readonly server: ServerRef;
  /** The name the platform shows its server by; absent for the platform's own server, shown without one. */
  readonly serverName: string | undefined;
  readonly place: readonly string[];
  readonly placeRef: PlaceRef;
  readonly host: string;
  readonly port: number;
  readonly mainUser: string;
  readonly mainPassword: Secret;
  /** Whether Pitrus created it (a restored database), which allows Pitrus to delete it. */
  readonly createdByPitrus: boolean;
  /** The start-up settings the platform stores, in the platform's channel, and the files mounted. */
  startup: RenderedSettings;
  files: DatabaseFile[];
  /** The start-up settings in effect, which a start or a restart takes from those stored. */
  settingsInEffect: RenderedSettings;
  readonly dataVolumes: readonly string[];
  readonly dataPath: string;
  /** The files of its data volume, by path inside the volume. */
  readonly volume: Map<string, string>;
  /** Whether its data volume holds data: written by a job, or by the database once started. */
  volumeHasData: boolean;
  status: DatabaseStatus;
  /** The parts of its creation that are done. */
  readonly created: Set<StepPart>;
  readonly logs: string[];
  restarts: number;
  /** Whether it joins the platform's network. A copy takes the original's. */
  onPlatformNetwork: boolean;
  /** Running settings of its own that the platform cannot give a copy of it, which a copy reports. */
  notCopiable: readonly NotCopiedSetting[];
  /** For a copy, the running settings of its original it could not be given. */
  notCopied: readonly NotCopiedSetting[];
}

/** A job of the fake platform. */
export interface FakeJob {
  readonly definition: JobDefinition;
  /** The server it runs on: its database's when it was deployed. */
  readonly server: ServerRef;
  readonly tasks: Map<string, TaskState>;
  readonly logs: Map<string, string[]>;
  /** The files of its work volume, by path inside the volume. */
  readonly work: Map<string, string>;
}

/** An agent's service on the fake platform. */
export interface FakeAgent {
  readonly name: ResourceName;
  readonly server: ServerRef;
  readonly placeRef: PlaceRef | undefined;
  image: string;
  settings: readonly TaskVariable[];
  /** The settings it runs with, which a redeployment takes from those stored. */
  deployedSettings: readonly TaskVariable[] | undefined;
  deployments: number;
}

/** What the fake platform is made with. */
export interface FakePlatformOptions {
  readonly name?: string;
  readonly settingsChannel?: SettingsChannel;
  /** The only key `open` accepts. */
  readonly apiKey?: Secret;
  /** The engine whose databases stand behind the platform's, and which runs the `pitrus-fake` tasks. */
  readonly engine?: FakeEngine;
  /**
   * Runs a `pitrus-agent <command>` line of a task, a command of the agent program, and returns its exit code. The
   * task's work volume is given, by path inside it. Without it, such a line is an error.
   */
  readonly agentCommand?: (command: string, task: JobTask, work: Map<string, string>) => number;
}

/** Thrown by the fake platform when a task's script holds a line outside the subset of the shell it reads. */
export class FakeScriptError extends Error {
  constructor(line: string) {
    super(`The fake platform does not read this line of a task's script: ${line}`);
    this.name = "FakeScriptError";
  }
}

const CREATE_PARTS: readonly StepPart[] = ["create", "copy-settings", "copy-files"];

function itemsOf(settings: RenderedSettings): readonly string[] {
  return settings.channel === "arguments" ? settings.arguments : settings.lines;
}

function withItems(channel: SettingsChannel, items: readonly string[]): RenderedSettings {
  return channel === "arguments" ? { channel, arguments: [...items] } : { channel, lines: [...items] };
}

/** Settings of the same channel, command and environment as others, with other items. */
function withItemsOf(settings: RenderedSettings, items: readonly string[]): RenderedSettings {
  const rendered =
    settings.channel === "arguments" && settings.command !== undefined
      ? { channel: "arguments" as const, command: [...settings.command], arguments: [...items] }
      : withItems(settings.channel, items);
  return settings.environment === undefined ? rendered : { ...rendered, environment: [...settings.environment] };
}

/** A copy of settings, the command included, that no later change of the original reaches. */
function copyOf(settings: RenderedSettings): RenderedSettings {
  return withItemsOf(settings, itemsOf(settings));
}

/** Where a run of items starts in a list, or -1. */
function runIndex(list: readonly string[], run: readonly string[]): number {
  if (run.length === 0) return 0;
  for (let i = 0; i + run.length <= list.length; i++) {
    if (run.every((item, j) => list[i + j] === item)) return i;
  }
  return -1;
}

function sameContent(a: string | Secret, b: string | Secret): boolean {
  if (a instanceof Secret || b instanceof Secret) {
    return a instanceof Secret && b instanceof Secret && a.equals(b);
  }
  return a === b;
}

function sameVariables(a: readonly TaskVariable[], b: readonly TaskVariable[]): boolean {
  return a.length === b.length && a.every((v, i) => v.name === b[i]?.name && sameContent(v.value, b[i].value));
}

function failed(state: TaskState | undefined): boolean {
  return (
    state === undefined ||
    state.state === "stopped-without-result" ||
    (state.state === "exited" && state.exitCode !== 0)
  );
}

function pending(remaining: readonly StepPart[]): Pending {
  return { state: "pending", remaining };
}

/** A blocked observation, naming the resource in cause when the fake knows it, as a platform does. */
function blocked(reason: BlockReason, resource: string | undefined): Observation {
  return { state: "blocked", reason, ...(resource === undefined ? {} : { resource }) };
}

/** The name a step gives a database by, if it gives one rather than a reference. */
function nameIn(handle: DatabaseHandle): string | undefined {
  return "name" in handle ? handle.name : undefined;
}

/** What a task's script did: its exit code, or none if it stopped without a result, and the lines it printed. */
interface ScriptRun {
  readonly code: number | undefined;
  readonly logs: string[];
}

const PRINTF = /^printf '%s' '([^']*)' > '([^']*)'$/u;
const TEST_CAT = /^test "\$\(cat '([^']*)'\)" = '([^']*)'$/u;
const ECHO = /^echo '([^']*)'$/u;
const EXIT = /^exit (\d{1,3})$/u;
const SERVED = /^pitrus-fake-served '([^']*)' '([^']*)'$/u;
const AGENT = /^pitrus-agent ([a-z0-9-]+)$/u;

/** A platform in memory, with one shared session. */
export class FakePlatform implements Platform {
  readonly name: string;
  readonly capabilities: PlatformCapabilities;
  readonly databases = new Map<DatabaseRef, FakeDatabase>();
  readonly jobs = new Map<ResourceName, FakeJob>();
  readonly agents = new Map<ResourceName, FakeAgent>();
  /** Every part of a step applied, in order, as `<step kind>:<part>`. */
  readonly applied: string[] = [];
  /**
   * The servers other than its own, by reference, with the name it shows each by: those of its databases on another
   * server are added as they are, and a test adds a server without a database, or two of the same name.
   */
  readonly servers = new Map<ServerRef, string>();
  /** The release its sessions report: a test makes it one the adapter does not support. */
  release: PlatformRelease = { name: "fake-1", supported: true };
  /** Pitrus's own service, by the container it runs in and its image: none by default, as when the key misses it. */
  ownService: { readonly container: string; image: string } | undefined;
  /** What asking for another image of that service answers in place of "asked", which changes nothing. */
  ownImageRefusal: Exclude<OwnImageUpdate["state"], "asked"> | undefined;
  /**
   * How a change of that image ends, for the process that asked: never by default, as on a real platform, which
   * replaces that process.
   */
  ownImageEnd: () => Promise<OwnImageEnd> = () => new Promise(() => undefined);
  readonly #apiKey: Secret | undefined;
  readonly #engine: FakeEngine | undefined;
  readonly #agentCommand: FakePlatformOptions["agentCommand"];
  #partsBeforeInterruption: number | undefined;
  /**
   * Called before each part of a step is applied, with the step's kind and the part: a test throws from it to stop
   * a procedure there, wherever the step is in it.
   */
  beforePart: ((kind: PlatformStep["kind"], part: StepPart) => void) | undefined;
  /** What each observation was given of the resources its step created before, for the tests of resumption. */
  readonly observedCreated: (readonly string[])[] = [];
  /** The databases created by the step being applied, reported once its `apply` ends, even by an error. */
  #createdNow: string[] = [];
  #nextRef = 1;

  constructor(options: FakePlatformOptions = {}) {
    this.name = options.name ?? "fake";
    this.capabilities = Object.freeze({ settingsChannel: options.settingsChannel ?? "arguments" });
    this.#apiKey = options.apiKey;
    this.#engine = options.engine;
    this.#agentCommand = options.agentCommand;
  }

  /** Adds a database that exists before Pitrus, such as an original: running, its volume holding data. */
  addDatabase(fields: {
    readonly name: string;
    readonly engine?: string;
    readonly image?: string;
    readonly server?: ServerRef;
    readonly serverName?: string;
    /** Where it stands on the platform, by the names the platform shows. */
    readonly place?: readonly string[];
    /** The name the network reaches it by, unique on a real platform: its name by default. */
    readonly host?: string;
    readonly mainUser?: string;
    readonly mainPassword: Secret;
    readonly startup?: readonly string[];
    /** A command of its own, in place of its image's, in the arguments channel. */
    readonly command?: readonly string[];
    readonly files?: readonly DatabaseFile[];
    readonly dataPath?: string;
    readonly onPlatformNetwork?: boolean;
    readonly notCopiable?: readonly NotCopiedSetting[];
  }): FakeDatabase {
    const database = this.#insert({ ...fields, createdByPitrus: false, status: "never-started" });
    const items = fields.startup ?? [];
    database.startup =
      fields.command !== undefined && this.capabilities.settingsChannel === "arguments"
        ? { channel: "arguments", command: [...fields.command], arguments: [...items] }
        : withItems(this.capabilities.settingsChannel, items);
    database.files = [...(fields.files ?? [])];
    database.onPlatformNetwork = fields.onPlatformNetwork ?? true;
    database.notCopiable = [...(fields.notCopiable ?? [])];
    this.#start(database);
    return database;
  }

  /**
   * Makes the next `apply` stop with a {@link FakeInterruption} after this many parts of its step, 0 for none at all.
   * Applies to one call only.
   */
  interruptAfter(parts: number): void {
    this.#partsBeforeInterruption = parts;
  }

  /** The database of a handle, if there is one. */
  find(handle: DatabaseHandle): FakeDatabase | undefined {
    if ("ref" in handle) {
      return this.databases.get(handle.ref);
    }
    return [...this.databases.values()].find((database) => database.name === handle.name);
  }

  /** The platform's own server, which it shows without a name: the one its databases are on by default. */
  static readonly OWN_SERVER = serverRef("server-1");

  /**
   * The database's reference, as its listing gives it, from its identifier or the address of its page
   * (`https://<panel>/databases/<reference>`): text with a space in it is no identifier.
   */
  databaseRefShown(identifier: string): DatabaseRef | undefined {
    const text = identifier.trim();
    const page = /\/databases\/([^/?#\s]+)\/?(?:[?#].*)?$/u.exec(text)?.[1];
    const ref = page ?? text;
    return ref === "" || /[\s/]/u.test(ref) ? undefined : databaseRef(ref);
  }

  serverRefShown(name: string): ServerRef {
    const text = name.trim();
    return text === "" ? FakePlatform.OWN_SERVER : serverRef(`by-name:${text}`);
  }

  serverNameIn(server: ServerRef): string | undefined {
    return server.startsWith("by-name:") ? server.slice("by-name:".length) : undefined;
  }

  describe(step: PlatformStep, known: KnownDatabases): ManualInstruction {
    const values: Record<string, string | Secret> = {};
    const files: InstructionFile[] = [];
    const missing = new Set<keyof KnownDatabase>();
    let asks: ManualInstruction["asks"] = [];
    switch (step.kind) {
      case "configure-database":
        values.database = handleKey(step.database);
        values.presence = step.presence;
        values.settings = itemsOf(step.rendered).join("\n");
        files.push(...step.files.map((file) => ({ name: file.path, content: file.content })));
        break;
      case "restart-database":
      case "start-database":
      case "stop-database":
      case "delete-database":
        values.database = handleKey(step.database);
        break;
      case "create-database":
        values.name = step.name;
        values.like = step.like;
        if (step.startup !== undefined) values.startup = itemsOf(step.startup).join("\n");
        if (step.image !== undefined) values.image = step.image;
        asks = ["database", "dataVolumes", "host", "image"];
        break;
      case "run-job": {
        const { job } = step;
        const database = known[handleKey(job.database)] ?? {};
        values.name = job.name;
        values.agentImage = job.agentImage;
        if (job.tasks.some((task) => task.image === "database")) {
          if (database.image === undefined) missing.add("image");
          else values.databaseImage = database.image;
        }
        if (job.tasks.some((task) => task.dataVolumePath !== undefined)) {
          const volume = database.dataVolumes?.[0];
          if (volume === undefined) missing.add("dataVolumes");
          else values.dataVolume = volume;
        }
        for (const task of job.tasks) {
          for (const variable of task.variables) {
            if (variable.value instanceof Secret) values[`${task.name}.${variable.name}`] = variable.value;
          }
        }
        const blocks = job.tasks.map((task) => {
          const variables = task.variables.map(
            (v) => `${v.name}=${typeof v.value === "string" ? v.value : `(secret ${task.name}.${v.name})`}`,
          );
          return [`${task.name} (${task.image}) after [${task.after.join(" ")}]`, ...variables, task.script].join("\n");
        });
        files.push({ name: "job", content: blocks.join("\n\n") });
        break;
      }
      case "delete-job":
      case "delete-agent":
        values.name = step.name;
        values.server = step.server;
        break;
      case "deploy-agent":
        values.name = step.agent.name;
        values.server = step.agent.server;
        if (step.agent.placeRef !== undefined) values.place = step.agent.placeRef;
        values.image = step.agent.image;
        for (const variable of step.agent.settings) values[`settings.${variable.name}`] = variable.value;
        break;
    }
    const message = step.kind === "deploy-agent" && step.replaces === true ? "replace-agent" : step.kind;
    return { message: `fake.${message}`, values, files, asks, missing: [...missing] };
  }

  open(apiKey: Secret): PlatformSession {
    if (this.#apiKey !== undefined && !this.#apiKey.equals(apiKey)) {
      throw new Error("The fake platform refuses this key.");
    }
    return {
      release: () => Promise.resolve(this.release),
      listDatabases: () => Promise.resolve([...this.databases.values()].map((database) => this.#summary(database))),
      listServers: () => {
        const servers = new Map(this.servers);
        for (const database of this.databases.values()) {
          if (database.serverName !== undefined && !servers.has(database.server)) {
            servers.set(database.server, database.serverName);
          }
        }
        return Promise.resolve([...servers].map(([ref, name]) => ({ ref, name })));
      },
      readDatabase: (handle) => {
        const database = this.find(handle);
        return Promise.resolve(database === undefined ? undefined : this.#details(database));
      },
      renameDatabase: (ref, name) => {
        const database = this.databases.get(ref);
        if (database === undefined) return Promise.resolve("unseen");
        if (database.createdByPitrus) return Promise.resolve("created-by-pitrus");
        database.name = name;
        return Promise.resolve("renamed");
      },
      updateOwnImage: (container, image) => {
        const own = this.ownService;
        if (own?.container !== container) return Promise.resolve({ state: "unseen" });
        if (this.ownImageRefusal !== undefined) return Promise.resolve({ state: this.ownImageRefusal });
        const former = own.image;
        own.image = image;
        const ended = this.ownImageEnd().then((end) => {
          if (end === "failed") own.image = former;
          return end;
        });
        return Promise.resolve({ state: "asked", ended });
      },
      readDatabaseLogs: (handle, lines) => Promise.resolve(this.find(handle)?.logs.slice(-lines) ?? []),
      readJob: (name) => {
        const job = this.jobs.get(name);
        return Promise.resolve(job === undefined ? undefined : this.#report(job));
      },
      readJobLogs: (name, task, lines) => Promise.resolve(this.jobs.get(name)?.logs.get(task)?.slice(-lines) ?? []),
      // Async, so that a failure, an interruption included, rejects the promise as a real platform's would.
      observe: async (step, created) => {
        if (created !== undefined && created.length > 0) this.observedCreated.push(created);
        return Promise.resolve(this.#observe(step));
      },
      apply: async (step, observed, onCreated) => {
        this.#createdNow = [];
        try {
          return await Promise.resolve(this.#apply(step, observed));
        } finally {
          for (const resource of this.#createdNow.splice(0)) await onCreated?.(resource);
        }
      },
    };
  }

  #insert(fields: {
    readonly name: string;
    readonly engine?: string;
    readonly image?: string;
    readonly server?: ServerRef;
    readonly serverName?: string | undefined;
    readonly place?: readonly string[];
    readonly placeRef?: PlaceRef;
    readonly mainUser?: string;
    readonly host?: string;
    readonly mainPassword: Secret;
    readonly dataPath?: string;
    readonly createdByPitrus: boolean;
    readonly status: DatabaseStatus;
  }): FakeDatabase {
    const ref = databaseRef(`database-${String(this.#nextRef++)}`);
    const channel = this.capabilities.settingsChannel;
    const database: FakeDatabase = {
      ref,
      name: fields.name,
      engine: fields.engine ?? "fake",
      image: fields.image ?? "fake-database:1",
      server: fields.server ?? FakePlatform.OWN_SERVER,
      serverName: fields.serverName,
      place: fields.place ?? ["project", "environment"],
      placeRef: fields.placeRef ?? placeRef("place-1"),
      host: fields.host ?? fields.name,
      port: 4000,
      mainUser: fields.mainUser ?? "main",
      mainPassword: fields.mainPassword,
      createdByPitrus: fields.createdByPitrus,
      startup: withItems(channel, []),
      files: [],
      settingsInEffect: withItems(channel, []),
      dataVolumes: [`${fields.host ?? fields.name}-data`],
      dataPath: fields.dataPath ?? "/var/lib/fake",
      volume: new Map(),
      volumeHasData: false,
      status: fields.status,
      created: new Set(),
      logs: [],
      restarts: 0,
      onPlatformNetwork: true,
      notCopiable: [],
      notCopied: [],
    };
    this.databases.set(ref, database);
    if (this.#engine !== undefined && this.#engine.find(database.host) === undefined) {
      this.#engine.addDatabase(database.host).up = false;
    }
    return database;
  }

  /** Starts or restarts a database: its stored settings take effect, and it writes its files to its volume. */
  #start(database: FakeDatabase): void {
    database.settingsInEffect = database.startup;
    database.status = "running";
    database.volumeHasData = true;
    database.logs.push(`fake: ${database.name} started ${itemsOf(database.startup).join(" ")}`.trim());
    const engineDatabase = this.#engine?.find(database.host);
    if (engineDatabase !== undefined && this.#engine !== undefined) {
      engineDatabase.settingsInEffect = this.#engine.parseRendered(database.startup);
      engineDatabase.up = true;
    }
  }

  #summary(database: FakeDatabase): DatabaseSummary {
    const { ref, name, engine, image, server, serverName, place } = database;
    return {
      ref,
      name,
      engine,
      image,
      server,
      ...(serverName === undefined ? {} : { serverName }),
      place,
      placeRef: database.placeRef,
    };
  }

  #details(database: FakeDatabase): DatabaseDetails {
    return {
      ...this.#summary(database),
      host: database.host,
      port: database.port,
      mainUser: database.mainUser,
      mainPassword: database.mainPassword,
      startup: copyOf(database.startup),
      files: [...database.files],
      dataVolumes: [...database.dataVolumes],
      dataPath: database.dataPath,
      status: database.status,
      onPlatformNetwork: database.onPlatformNetwork,
    };
  }

  #report(job: FakeJob): JobReport {
    return { name: job.definition.name, tasks: Object.fromEntries(job.tasks) };
  }

  #createdOutcome(database: FakeDatabase): StepOutcome {
    const { ref, host, image } = database;
    return {
      database: ref,
      dataVolumes: [...database.dataVolumes],
      host,
      image,
      ...(database.notCopied.length === 0 ? {} : { notCopied: [...database.notCopied] }),
    };
  }

  #checkChannel(rendered: RenderedSettings): void {
    if (rendered.channel !== this.capabilities.settingsChannel) {
      throw new Error("The settings are rendered for another channel than the platform's.");
    }
  }

  #observe(step: PlatformStep): Observation {
    switch (step.kind) {
      case "configure-database": {
        this.#checkChannel(step.rendered);
        const database = this.find(step.database);
        if (database === undefined) {
          return blocked("not-found", nameIn(step.database));
        }
        const present = step.presence === "present";
        const remaining: StepPart[] = [];
        const hasFiles = step.files.every((file) =>
          database.files.some((f) => f.path === file.path && sameContent(f.content, file.content)),
        );
        const noFiles = step.files.every((file) => !database.files.some((f) => f.path === file.path));
        if (present ? !hasFiles : !noFiles) remaining.push("files");
        const items = itemsOf(step.rendered);
        const found = runIndex(itemsOf(database.startup), items) >= 0;
        if (items.length > 0 && found !== present) remaining.push("settings");
        return remaining.length === 0 ? { state: "done", outcome: { database: database.ref } } : pending(remaining);
      }
      case "restart-database":
        return this.find(step.database) === undefined
          ? blocked("not-found", nameIn(step.database))
          : { state: "unknown" };
      case "create-database": {
        if (step.startup !== undefined) this.#checkChannel(step.startup);
        const existing = this.find({ name: step.name });
        if (existing === undefined) {
          return this.databases.has(step.like) ? pending(CREATE_PARTS) : blocked("not-found", undefined);
        }
        if (!existing.createdByPitrus) {
          return blocked("name-taken", step.name);
        }
        const remaining = CREATE_PARTS.filter((part) => !existing.created.has(part));
        return remaining.length === 0 ? { state: "done", outcome: this.#createdOutcome(existing) } : pending(remaining);
      }
      case "start-database": {
        const database = this.find(step.database);
        if (database === undefined) {
          return blocked("not-found", nameIn(step.database));
        }
        return database.status === "never-started"
          ? pending(["start"])
          : { state: "done", outcome: { database: database.ref } };
      }
      case "stop-database": {
        const database = this.find(step.database);
        if (database === undefined) {
          return blocked("not-found", nameIn(step.database));
        }
        return database.status === "stopped"
          ? { state: "done", outcome: { database: database.ref } }
          : pending(["stop"]);
      }
      case "run-job": {
        const database = this.find(step.job.database);
        if (database === undefined) {
          return blocked("not-found", nameIn(step.job.database));
        }
        const job = this.jobs.get(step.job.name);
        if (job === undefined) {
          const mountsVolume = step.job.tasks.some((task) => task.dataVolumePath !== undefined);
          return mountsVolume && database.volumeHasData
            ? blocked("volume-not-empty", database.dataVolumes[0] ?? database.name)
            : pending(["deploy", "run"]);
        }
        const report = this.#report(job);
        const states = [...job.tasks.values()];
        if (states.some((s) => failed(s) && s.state !== "waiting")) {
          return { state: "blocked", reason: "job-failed", job: report };
        }
        return states.every((s) => s.state === "exited")
          ? { state: "done", outcome: { job: report } }
          : pending(["run"]);
      }
      case "delete-job": {
        const job = this.jobs.get(step.name);
        if (job === undefined) return { state: "done", outcome: {} };
        return job.server === step.server ? pending(["delete"]) : blocked("name-taken", step.name);
      }
      case "deploy-agent": {
        const agent = this.agents.get(step.agent.name);
        if (agent === undefined) {
          return pending(["create", "settings", "redeploy"]);
        }
        // An agent of that name elsewhere is another one, which moving would cut from what it has not stored yet.
        if (agent.server !== step.agent.server || agent.placeRef !== step.agent.placeRef) {
          return blocked("name-taken", step.agent.name);
        }
        const remaining: StepPart[] = [];
        if (agent.image !== step.agent.image || !sameVariables(agent.settings, step.agent.settings)) {
          remaining.push("settings");
        }
        if (
          remaining.length > 0 ||
          agent.deployedSettings === undefined ||
          !sameVariables(agent.deployedSettings, step.agent.settings)
        ) {
          remaining.push("redeploy");
        }
        return remaining.length === 0 ? { state: "done", outcome: {} } : pending(remaining);
      }
      case "delete-agent": {
        const agent = this.agents.get(step.name);
        if (agent === undefined) return { state: "done", outcome: {} };
        return agent.server === step.server ? pending(["delete"]) : blocked("name-taken", step.name);
      }
      case "delete-database": {
        const database = this.find(step.database);
        if (database === undefined) {
          return { state: "done", outcome: {} };
        }
        return database.createdByPitrus ? pending(["delete"]) : blocked("not-created-by-pitrus", database.name);
      }
    }
  }

  #apply(step: PlatformStep, observed: Applicable): StepOutcome {
    const budget = this.#partsBeforeInterruption;
    this.#partsBeforeInterruption = undefined;
    let done = 0;
    const part = (name: StepPart, action: () => void): void => {
      if (observed.state === "pending" && !observed.remaining.includes(name)) {
        return;
      }
      if (budget !== undefined && done >= budget) {
        throw new FakeInterruption();
      }
      this.beforePart?.(step.kind, name);
      action();
      this.applied.push(`${step.kind}:${name}`);
      done++;
    };
    return this.#applyParts(step, part)();
  }

  #applyParts(step: PlatformStep, part: (name: StepPart, action: () => void) => void): () => StepOutcome {
    switch (step.kind) {
      case "configure-database": {
        this.#checkChannel(step.rendered);
        const database = this.#require(step.database);
        part("files", () => {
          database.files = database.files.filter((f) => !step.files.some((file) => file.path === f.path));
          if (step.presence === "present") database.files.push(...step.files);
        });
        part("settings", () => {
          const stored = [...itemsOf(database.startup)];
          const items = itemsOf(step.rendered);
          const at = runIndex(stored, items);
          if (step.presence === "present" && at < 0) stored.push(...items);
          if (step.presence === "absent" && at >= 0) stored.splice(at, items.length);
          database.startup = withItemsOf(database.startup, stored);
        });
        return () => ({ database: database.ref });
      }
      case "restart-database": {
        const database = this.#require(step.database);
        part("restart", () => {
          this.#start(database);
          database.restarts++;
        });
        return () => ({ database: database.ref });
      }
      case "stop-database": {
        const database = this.#require(step.database);
        part("stop", () => {
          database.status = "stopped";
          database.logs.push(`fake: ${database.name} stopped`);
          const engineDatabase = this.#engine?.find(database.host);
          if (engineDatabase !== undefined) engineDatabase.up = false;
        });
        return () => ({ database: database.ref });
      }
      case "create-database": {
        const like = this.databases.get(step.like);
        if (like === undefined) {
          throw new Error("The database to create a copy of is gone.");
        }
        let created = this.find({ name: step.name });
        part("create", () => {
          created = this.#insert({
            name: step.name,
            engine: like.engine,
            image: step.image ?? like.image,
            server: like.server,
            serverName: like.serverName,
            place: like.place,
            placeRef: like.placeRef,
            mainUser: like.mainUser,
            mainPassword: like.mainPassword,
            dataPath: like.dataPath,
            createdByPitrus: true,
            status: "never-started",
          });
          created.onPlatformNetwork = like.onPlatformNetwork;
          created.notCopied = like.notCopiable;
          created.created.add("create");
          this.#createdNow.push(created.ref);
        });
        const target = (): FakeDatabase => {
          if (created === undefined) throw new Error("The created database is gone.");
          return created;
        };
        part("copy-settings", () => {
          const startup = step.startup ?? like.startup;
          target().startup = copyOf(startup);
          target().created.add("copy-settings");
        });
        part("copy-files", () => {
          target().files = [...like.files];
          target().created.add("copy-files");
        });
        return () => this.#createdOutcome(target());
      }
      case "start-database": {
        const database = this.#require(step.database);
        part("start", () => {
          this.#start(database);
        });
        return () => ({ database: database.ref });
      }
      case "run-job": {
        const definition = step.job;
        part("deploy", () => {
          this.jobs.set(definition.name, {
            definition,
            server: this.#require(definition.database).server,
            tasks: new Map(definition.tasks.map((task) => [task.name, { state: "waiting" }])),
            logs: new Map(definition.tasks.map((task) => [task.name, []])),
            work: new Map(),
          });
        });
        part("run", () => {
          const job = this.jobs.get(definition.name);
          if (job === undefined) throw new Error("The job is gone.");
          this.#runJob(job);
        });
        return () => {
          const job = this.jobs.get(definition.name);
          return job === undefined ? {} : { job: this.#report(job) };
        };
      }
      case "delete-job":
        part("delete", () => {
          // The job's work volume goes with it; a database's data volume never does.
          this.jobs.delete(step.name);
        });
        return () => ({});
      case "deploy-agent": {
        const definition: AgentDefinition = step.agent;
        part("create", () => {
          this.agents.set(definition.name, {
            name: definition.name,
            server: definition.server,
            placeRef: definition.placeRef,
            image: definition.image,
            settings: [],
            deployedSettings: undefined,
            deployments: 0,
          });
        });
        const agent = (): FakeAgent => {
          const found = this.agents.get(definition.name);
          if (found === undefined) throw new Error("The agent's service is gone.");
          return found;
        };
        part("settings", () => {
          agent().image = definition.image;
          agent().settings = [...definition.settings];
        });
        part("redeploy", () => {
          agent().deployedSettings = agent().settings;
          agent().deployments++;
        });
        return () => ({});
      }
      case "delete-agent":
        part("delete", () => {
          this.agents.delete(step.name);
        });
        return () => ({});
      case "delete-database": {
        const database = this.#require(step.database);
        part("delete", () => {
          this.databases.delete(database.ref);
        });
        return () => ({});
      }
    }
  }

  /** Runs the tasks of a job in the order their `after` gives; a task after one that failed never starts. */
  #runJob(job: FakeJob): void {
    const definition = job.definition;
    const database = this.find(definition.database);
    let progress = true;
    while (progress) {
      progress = false;
      for (const task of definition.tasks) {
        if (job.tasks.get(task.name)?.state !== "waiting") continue;
        const before = task.after.map((name) => job.tasks.get(name));
        if (before.some((s) => failed(s) && s?.state !== "waiting")) {
          job.tasks.set(task.name, { state: "stopped-without-result" });
          progress = true;
          continue;
        }
        if (!before.every((s) => s?.state === "exited")) continue;
        const run = this.#runScript(task, job, database);
        const logs = job.logs.get(task.name) ?? [];
        logs.push(...run.logs);
        if (run.code === undefined) {
          job.tasks.set(task.name, { state: "stopped-without-result" });
        } else {
          logs.push(`${JOB_RESULT_MARKER} ${task.name} ${String(run.code)}`);
          job.tasks.set(task.name, { state: "exited", exitCode: run.code });
        }
        job.logs.set(task.name, logs);
        progress = true;
      }
    }
    for (const [name, state] of job.tasks) {
      if (state.state === "waiting") job.tasks.set(name, { state: "stopped-without-result" });
    }
  }

  /**
   * Carries out a task's script, line by line, as `sh` would: without `-e` unless the script sets it. Understood:
   * `true`, `false`, `set -e`, `exit <n>`, `kill -KILL $$` (stops without a result), `echo '<text>'`,
   * `printf '%s' '<text>' > '<path>'` and `test "$(cat '<path>')" = '<text>'`, a path being inside the data volume
   * or the work volume as the task mounts them; `pitrus-fake-served '<file>' '<text>'`, which succeeds if the job's
   * database runs on a data volume that holds that file; a `pitrus-fake` line, handed to the fake engine; and a
   * `pitrus-agent <command>` line, handed to the test's handler.
   *
   * @throws {@link FakeScriptError} On any other line, or a `pitrus-fake` or `pitrus-agent` line with nothing to
   *   hand it to: a script the fake does not read is the test's mistake, not an exit code.
   */
  #runScript(task: JobTask, job: FakeJob, database: FakeDatabase | undefined): ScriptRun {
    const logs: string[] = [];
    const local = new Map<string, string>();
    const place = (path: string): { files: Map<string, string>; key: string; data: boolean } => {
      const data = task.dataVolumePath;
      const work = task.workPath;
      if (database !== undefined && data !== undefined && path.startsWith(`${data}/`)) {
        return { files: database.volume, key: path.slice(data.length + 1), data: true };
      }
      if (work !== undefined && path.startsWith(`${work}/`)) {
        return { files: job.work, key: path.slice(work.length + 1), data: false };
      }
      return { files: local, key: path, data: false };
    };
    let errexit = false;
    let status = 0;
    for (const raw of task.script.split("\n")) {
      const line = raw.trim();
      if (line.length === 0 || line.startsWith("#")) continue;
      let match: RegExpExecArray | null;
      if (line === "set -e") {
        errexit = true;
        status = 0;
      } else if (line === "true") {
        status = 0;
      } else if (line === "false") {
        status = 1;
      } else if (line === "kill -KILL $$") {
        return { code: undefined, logs };
      } else if ((match = EXIT.exec(line)) !== null) {
        return { code: Number(match[1]), logs };
      } else if ((match = ECHO.exec(line)) !== null) {
        logs.push(match[1] ?? "");
        status = 0;
      } else if ((match = PRINTF.exec(line)) !== null) {
        const target = place(match[2] ?? "");
        target.files.set(target.key, match[1] ?? "");
        if (target.data && database !== undefined) database.volumeHasData = true;
        status = 0;
      } else if ((match = TEST_CAT.exec(line)) !== null) {
        const target = place(match[1] ?? "");
        status = target.files.get(target.key) === match[2] ? 0 : 1;
      } else if ((match = SERVED.exec(line)) !== null) {
        status = database?.status === "running" && database.volume.get(match[1] ?? "") === match[2] ? 0 : 1;
      } else if (line.startsWith("pitrus-fake ") && this.#engine !== undefined) {
        status = this.#engine.runTask(task);
      } else if ((match = AGENT.exec(line)) !== null && this.#agentCommand !== undefined) {
        status = this.#agentCommand(match[1] ?? "", task, job.work);
      } else {
        throw new FakeScriptError(line);
      }
      if (errexit && status !== 0) {
        return { code: status, logs };
      }
    }
    return { code: status, logs };
  }

  #require(handle: DatabaseHandle): FakeDatabase {
    const database = this.find(handle);
    if (database === undefined) {
      throw new Error("The fake platform has no such database.");
    }
    return database;
  }
}

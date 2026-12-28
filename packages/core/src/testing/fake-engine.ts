// An engine in memory, for the tests of the core and of the programs (docs/adr/0006-engine-seam.md). Its databases
// are lists of changes with the time each was made; its log positions count changes. Its capture is live: it gives
// the current segment again as it grows and waits for more until stopped. It runs no database: the tasks it writes
// are `pitrus-fake <command>` lines, which `runTask` carries out against its databases.

import {
  type Activation,
  type ActivationRequest,
  type Backup,
  type BackupBounds,
  type BackupKind,
  changeTimes as makeChangeTimes,
  type ChangeTimes,
  type CopyContext,
  type DatabaseAccess,
  type Engine,
  type EngineCapabilities,
  type Lineage,
  lineage as asLineage,
  LineageEndedError,
  type LogCapture,
  LogLostError,
  type NoteTask,
  type LogPosition,
  logPosition,
  type RenderedSettings,
  type RestorePlan,
  type RestoreRequest,
  type Segment,
  type SettingsChannel,
  type StartupSetting,
  UnreadableImageError,
  UnreadableStartupError,
} from "../seams/engine.js";
import {
  COPY_BACK_CHECK_TASK,
  type CopyBackCheck,
  type CopyBackExpectation,
  UnreadableCheckError,
} from "../seams/copy-back.js";
import type { JobTask, TaskVariable } from "../seams/jobs.js";
import { Secret, timeRange } from "../seams/values.js";
import {
  type KeptOffReason,
  UnreadableWorkingSettingsError,
  type WorkingRefusal,
  type WorkingRefusalCode,
  type WorkingSettingsReport,
} from "../seams/working.js";

const DIGITS = 12;
const FAKE_COMMAND = "pitrus-fake";

/**
 * The fake engine's settings that run a command, which the start-up of a restored copy leaves out, as PostgreSQL's
 * `archive_command` and `restore_command`.
 */
export const FAKE_COMMAND_SETTINGS: readonly string[] = Object.freeze(["on-archive", "on-restore"]);

/** The fake engine's capabilities unless told otherwise: those of an engine with physical, held-log backups. */
export const FAKE_CAPABILITIES: EngineCapabilities = Object.freeze({
  backupForm: "physical",
  incrementalBackups: true,
  restoreMode: "prepare-storage",
  logRetention: "held",
  activationRestarts: true,
  activationChangesNature: false,
  atomicCopyBack: true,
});

/** The first word of the line the fake engine's check of a copy back prints, then the report as JSON. */
export const FAKE_COPY_BACK_CHECK = "pitrus-fake-copy-back-check";

/** What the fake engine's check of a copy back finds unless told otherwise: nothing in the way. */
export const FAKE_COPY_BACK_FINDINGS: CopyBackCheck = Object.freeze({
  databases: [{ name: "app", restoredBytes: 1000, originalBytes: 1200 }],
  alreadyCopied: [],
  missingRoles: [],
  onlyRestored: [],
  onlyOriginal: [],
  removed: [],
  removedCount: 0,
  removedDigest: "none",
  copyAgainDigest: "none-again",
  sessions: [],
  space: { freeBytes: 1_000_000, neededBytes: 2000 },
  locks: { needed: 10, available: 6400 },
});

/** The output of the fake engine's check of a copy back that found what is given. */
export function fakeCopyBackCheckOutput(check: CopyBackCheck): string[] {
  return ["checking", `${FAKE_COPY_BACK_CHECK} ${JSON.stringify(check)}`];
}

/** A database of the fake engine: its lineage and the times of its changes, in order. */
export class FakeEngineDatabase {
  #lineage: Lineage;
  #changes: Date[] = [];
  readonly #ended = new Map<Lineage, readonly Date[]>();
  #waiting: (() => void)[] = [];
  /** Whether it answers; a test sets it to false to stand for a database that is down. */
  up = true;
  /** Whether it still holds log for the agent; `release` sets it to false. */
  holdsLog = true;
  /** Whether it dropped log it held for the agent, past its limit: `dropHeldLog` sets it, `clearLostLog` clears it. */
  lostLog = false;
  /** How many bytes of log it holds for the agent, as `retainedLog` tells it; undefined tells nothing. */
  retainedBytes: number | undefined;
  /** Where a capture without a position starts: once a loss is cleared, only what comes after it is held. */
  heldFrom = 0;
  /** The start-up settings in effect, which a restart sets. */
  settingsInEffect: readonly StartupSetting[] = [];
  /** The accounts its activation created. */
  readonly accounts = new Set<string>();
  /** The version it reports, which a check of the version compares; undefined runs the version of any check. */
  runs: string | undefined;
  /** The settings that run a command and are set in its configuration files, which activation notes. */
  commandsInFiles: readonly string[] = [];
  /** Whether its configuration cannot be read: its note tasks then exit with 2, which notes nothing and stops. */
  unreadableSettings = false;
  /** Whether it refuses changes of its settings files: the task that gives a copy its settings back exits with 1. */
  settingsLocked = false;
  /** How many times a task gave it its settings back, as a working database. */
  givenBack = 0;

  constructor(
    readonly host: string,
    lineage: string,
  ) {
    this.#lineage = asLineage(lineage);
  }

  get lineage(): Lineage {
    return this.#lineage;
  }

  /** The times of its changes in the current lineage, oldest first. */
  get changes(): readonly Date[] {
    return this.#changes;
  }

  /** Records a change made at a time, which must not be before the previous one, and wakes the captures. */
  write(at: Date): void {
    const last = this.#changes.at(-1);
    if (last !== undefined && at.getTime() < last.getTime()) {
      throw new Error("A change cannot be made before the previous one.");
    }
    this.#changes.push(new Date(at.getTime()));
    this.#wake();
  }

  /**
   * The times of the changes of a lineage it follows or has followed, oldest first, or undefined for a lineage it
   * never followed.
   */
  changesOf(lineage: Lineage): readonly Date[] | undefined {
    return lineage === this.#lineage ? this.#changes : this.#ended.get(lineage);
  }

  /**
   * Starts a new lineage, as a restore or a switchover does: its positions count from zero again. The log of the
   * lineage it leaves stays, for a capture started again from one of its positions.
   */
  branch(lineage: string): void {
    const next = asLineage(lineage);
    if (next === this.#lineage || this.#ended.has(next)) {
      throw new Error("A database branches into a lineage it never followed.");
    }
    this.#ended.set(this.#lineage, this.#changes);
    this.#lineage = next;
    this.#changes = [];
    this.#wake();
  }

  /**
   * Drops the log it held for the agent, as a database past its limit does: a capture gives what it still holds, then
   * fails with a {@link LogLostError}, until the loss is cleared.
   */
  dropHeldLog(): void {
    this.lostLog = true;
    this.#wake();
  }

  /** Resolves at the next change, or when `wake` is called. */
  nextChange(): Promise<void> {
    return new Promise((resolve) => this.#waiting.push(resolve));
  }

  /** Wakes whatever waits for a change. */
  wake(): void {
    this.#wake();
  }

  #wake(): void {
    const waiting = this.#waiting;
    this.#waiting = [];
    for (const resolve of waiting) resolve();
  }
}

/** What the fake engine is made with. */
export interface FakeEngineOptions {
  readonly name?: string;
  readonly versions?: readonly string[];
  readonly capabilities?: Partial<EngineCapabilities>;
  /** How many changes a complete segment holds. */
  readonly changesPerSegment?: number;
  /**
   * Whether segments carry `changes`, which prove the times of their changes; the fake sets them to the times of its
   * first and last change, which prove less than an engine's marks but never more. Default true.
   */
  readonly readsChangeTimes?: boolean;
  /**
   * Whether the first segment a capture gives carries `changes.start`. False leaves it out, as an engine whose marks
   * before a restart of the agent are lost. Default true.
   */
  readonly provesFirstChangeStart?: boolean;
  /** The clock of the agent, for the times segments are received and backups run. Default: the system's. */
  readonly now?: () => Date;
  /**
   * How a running capture fails when its database leaves its lineage: `lineage-ended` gives what remains of the
   * lineage, then throws a `LineageEndedError`; `failure` throws another error at once, as a capture whose tool loses
   * the database at a restart, and only a capture started again from one of its positions gives the rest, then
   * `LineageEndedError`. Default `lineage-ended`.
   */
  readonly endsLineageWith?: "lineage-ended" | "failure";
  /**
   * Whether a capture started from a position gives its first version of the segment that holds it without `changes`,
   * as an engine whose marks are lost at a restart: longer than the position, proving nothing of the times of its
   * changes. Default false.
   */
  readonly resumesWithoutChangeTimes?: boolean;
}

function changeTimes(start: Date, end: Date, provesStart: boolean): ChangeTimes {
  return makeChangeTimes(end, provesStart ? start : undefined);
}

function positionText(lineage: Lineage, index: number): LogPosition {
  return logPosition(`${lineage}/${String(index).padStart(DIGITS, "0")}`);
}

function parsePosition(position: LogPosition): { lineage: string; index: number } {
  const slash = position.lastIndexOf("/");
  const digits = position.slice(slash + 1);
  if (slash <= 0 || !/^\d+$/u.test(digits) || digits.length !== DIGITS) {
    throw new Error("Not a position of the fake engine.");
  }
  return { lineage: position.slice(0, slash), index: Number(digits) };
}

/**
 * The content of a segment the capture gave, one line per change, the time it was written: readable until the capture
 * is asked for the next segment, as the seam allows, so that a reader that asks for more before storing it fails here
 * as it could with a real engine. Lines join end to end, as the pieces of a segment do (docs/adr/0060).
 */
function segmentContent(times: readonly string[], gone: () => boolean): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(times.map((time) => `${time}\n`).join(""));
  return new ReadableStream(
    {
      pull(controller) {
        if (gone()) {
          controller.error(
            new Error("The segment is gone: the capture was asked for the next one before it was read."),
          );
          return;
        }
        controller.enqueue(bytes);
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
}

function accessVariables(prefix: string, access: DatabaseAccess): TaskVariable[] {
  return [
    { name: `${prefix}_HOST`, value: access.host },
    { name: `${prefix}_PORT`, value: String(access.port) },
    { name: `${prefix}_ACCOUNT`, value: access.account },
    { name: `${prefix}_PASSWORD`, value: access.password },
  ];
}

function task(name: string, command: string, extra: Partial<JobTask> = {}): JobTask {
  return {
    name,
    image: "database",
    script: `${FAKE_COMMAND} ${command}`,
    variables: [],
    network: true,
    after: [],
    ...extra,
  };
}

function variable(task: JobTask, name: string): string | undefined {
  const value = task.variables.find((v) => v.name === name)?.value;
  return value instanceof Secret ? value.reveal() : value;
}

/** An engine in memory. Add its databases with {@link FakeEngine.addDatabase}, then write changes to them. */
export class FakeEngine implements Engine {
  readonly name: string;
  readonly #versions: readonly string[];
  readonly #capabilities: EngineCapabilities;
  readonly #changesPerSegment: number;
  readonly #readsChangeTimes: boolean;
  readonly #provesFirstChangeStart: boolean;
  readonly #now: () => Date;
  readonly #endsLineageWith: "lineage-ended" | "failure";
  readonly #resumesWithoutChangeTimes: boolean;
  readonly #databases = new Map<string, FakeEngineDatabase>();
  /**
   * What a copy back finds in the original when it starts: its copy task refuses a client connected, too little space
   * or too small a lock table, and objects to remove other than those confirmed, as the engine's own does.
   */
  copyBackFindings: CopyBackCheck = FAKE_COPY_BACK_FINDINGS;

  constructor(options: FakeEngineOptions = {}) {
    this.name = options.name ?? "fake";
    this.#versions = options.versions ?? ["1"];
    this.#capabilities = Object.freeze({ ...FAKE_CAPABILITIES, ...options.capabilities });
    this.#changesPerSegment = options.changesPerSegment ?? 4;
    this.#readsChangeTimes = options.readsChangeTimes ?? true;
    this.#provesFirstChangeStart = options.provesFirstChangeStart ?? true;
    this.#now = options.now ?? (() => new Date());
    this.#endsLineageWith = options.endsLineageWith ?? "lineage-ended";
    this.#resumesWithoutChangeTimes = options.resumesWithoutChangeTimes ?? false;
    if (!Number.isInteger(this.#changesPerSegment) || this.#changesPerSegment < 1) {
      throw new Error("A segment holds at least one change.");
    }
  }

  /**
   * The start-up of a restored copy: the original's settings, those that run a command left out, and its environment
   * as it is. An image whose name holds no `fake` is refused first, as an image; then a command of the database's own,
   * or an item it does not read, which is not a setting in its form.
   */
  restoredStartup(original: RenderedSettings, copy: CopyContext): RenderedSettings {
    if (!copy.image.includes("fake")) {
      throw new UnreadableImageError();
    }
    const items = original.channel === "arguments" ? original.arguments : original.lines;
    const settings = this.parseRendered(original);
    if (settings.length !== items.length || (original.channel === "arguments" && original.command !== undefined)) {
      throw new UnreadableStartupError();
    }
    const kept = settings.filter((setting) => !FAKE_COMMAND_SETTINGS.includes(setting.name));
    const rendered = this.renderSettings(kept, original.channel);
    return original.environment === undefined ? rendered : { ...rendered, environment: original.environment };
  }

  /** How many changes a complete segment holds. */
  get changesPerSegment(): number {
    return this.#changesPerSegment;
  }

  /** Adds a database, reached by its host name. */
  addDatabase(host: string, lineage = `${host}-1`): FakeEngineDatabase {
    const database = new FakeEngineDatabase(host, lineage);
    this.#databases.set(host, database);
    return database;
  }

  /** The database reached by a host name, if there is one. */
  find(host: string): FakeEngineDatabase | undefined {
    return this.#databases.get(host);
  }

  /** The database reached by a host name. */
  database(host: string): FakeEngineDatabase {
    const database = this.find(host);
    if (database === undefined) {
      throw new Error(`The fake engine has no database at ${host}.`);
    }
    return database;
  }

  /** Reads back settings this engine rendered, as a platform's restart makes them take effect. */
  parseRendered(rendered: RenderedSettings): StartupSetting[] {
    const pattern = rendered.channel === "arguments" ? /^--([^=]+)=(.*)$/u : /^(\S+) = (.*)$/u;
    const items = rendered.channel === "arguments" ? rendered.arguments : rendered.lines;
    return items.flatMap((item) => {
      const match = pattern.exec(item);
      return match?.[1] === undefined || match[2] === undefined ? [] : [{ name: match[1], value: match[2] }];
    });
  }

  /**
   * Carries out a task this engine wrote, against its databases, and returns its exit code: what running it in a
   * job would give. A task of another origin exits with 127, as an unknown command.
   */
  runTask(task: JobTask): number {
    const [command, word] = task.script.trim().split(/\s+/u);
    if (command !== FAKE_COMMAND) {
      return 127;
    }
    const host = variable(task, "DATABASE_HOST");
    const database = host === undefined ? undefined : this.find(host);
    switch (word) {
      case "check-settings": {
        if (database?.up !== true) return 2;
        const asked = (variable(task, "SETTINGS") ?? "").split(";").filter((item) => item.length > 0);
        const inEffect = new Set(database.settingsInEffect.map(({ name, value }) => `${name}=${value}`));
        return asked.every((item) => inEffect.has(item)) ? 0 : 1;
      }
      case "check-version": {
        if (database?.up !== true) return 2;
        const family = variable(task, "FAMILY") ?? "";
        const { runs } = database;
        return runs === undefined || (this.supports(runs) && this.versionFamily(runs) === family) ? 0 : 1;
      }
      case "working-settings": {
        const copy = this.find(variable(task, "COPY_HOST") ?? "");
        const original = this.find(variable(task, "ORIGINAL_HOST") ?? "");
        if (copy?.up !== true || original?.up !== true) return 2;
        if (copy.settingsLocked) return 1;
        copy.givenBack++;
        return 0;
      }
      case "note-command": {
        if (database?.up !== true || database.unreadableSettings) return 2;
        return database.commandsInFiles.includes(variable(task, "SETTING") ?? "") ? 1 : 0;
      }
      case "create-account": {
        if (database?.up !== true) return 2;
        database.accounts.add(variable(task, "REPLICATION_ACCOUNT") ?? "");
        return 0;
      }
      case "copy-back-check":
      case "copy-back": {
        const original = this.find(variable(task, "ORIGINAL_HOST") ?? "");
        const restored = this.find(variable(task, "RESTORED_HOST") ?? "");
        if (original?.up !== true || restored?.up !== true) return 2;
        if (word === "copy-back-check") return 0;
        const found = this.copyBackFindings;
        // As the engines do: the digest and the sessions checked again; the plan refused the rest beforehand.
        const digest = variable(task, "COPY_AGAIN") === "1" ? found.copyAgainDigest : found.removedDigest;
        const blocked = found.sessions.length > 0 || digest !== variable(task, "EXPECTED_DIGEST");
        return blocked ? 1 : 0;
      }
      case "copy-back-marks-cleared": {
        const original = this.find(variable(task, "ORIGINAL_HOST") ?? "");
        return original?.up === true ? 0 : 2;
      }
      case "wait-until-ready":
      case "restore-summary":
      case "finish":
      case "load":
      case "replay":
        return database?.up === true ? 0 : 2;
      case "reconstruct":
      case "check-image":
        return 0;
      default:
        return 127;
    }
  }

  supports(version: string): boolean {
    return this.#versions.includes(version);
  }

  /** The fake's family of a version: what comes before its first dot, as "2" for "2.1". */
  versionFamily(version: string): string {
    if (!this.supports(version)) {
      throw new Error(`The fake engine does not support version ${version}.`);
    }
    return version.split(".")[0] ?? version;
  }

  capabilities(version: string): EngineCapabilities {
    if (!this.supports(version)) {
      throw new Error(`The fake engine does not support version ${version}.`);
    }
    return this.#capabilities;
  }

  activation(request: ActivationRequest): Activation {
    const capabilities = this.capabilities(request.version);
    return {
      settings: [{ name: "log", value: "on" }],
      files: [{ path: "/etc/fake/access", content: `replication ${request.replication.account} from network\n` }],
      tasks: [
        task("create-account", "create-account", {
          image: "agent",
          variables: [
            ...accessVariables("DATABASE", request.main),
            { name: "REPLICATION_ACCOUNT", value: request.replication.account },
            { name: "REPLICATION_PASSWORD", value: request.replication.password },
          ],
        }),
      ],
      notices: [
        ...(capabilities.activationRestarts ? (["restart"] as const) : []),
        ...(capabilities.activationChangesNature ? (["connection-strings"] as const) : []),
      ],
    };
  }

  renderSettings(settings: readonly StartupSetting[], channel: SettingsChannel): RenderedSettings {
    return channel === "arguments"
      ? { channel, arguments: settings.map(({ name, value }) => `--${name}=${value}`) }
      : { channel, lines: settings.map(({ name, value }) => `${name} = ${value}`) };
  }

  checkSettings(database: DatabaseAccess, settings: readonly StartupSetting[]): JobTask {
    return task("check-settings", "check-settings", {
      variables: [
        ...accessVariables("DATABASE", database),
        { name: "SETTINGS", value: settings.map(({ name, value }) => `${name}=${value}`).join(";") },
      ],
    });
  }

  checkVersion(database: DatabaseAccess, version: string): JobTask {
    return task("check-version", "check-version", {
      variables: [...accessVariables("DATABASE", database), { name: "FAMILY", value: this.versionFamily(version) }],
    });
  }

  activationNotes(database: DatabaseAccess): readonly NoteTask[] {
    return FAKE_COMMAND_SETTINGS.map((setting, index) => ({
      task: task(`note-command-${String(index + 1)}`, "note-command", {
        variables: [...accessVariables("DATABASE", database), { name: "SETTING", value: setting }],
      }),
      note: { code: "secret-command-in-file", setting },
    }));
  }

  restore(request: RestoreRequest): RestorePlan {
    const capabilities = this.capabilities(request.version);
    // The lists grow with the database: they go in a file of the work volume, never in a variable.
    const files = [
      { name: "TARGET", value: request.target.toISOString() },
      { name: "LIST", value: `${request.workPath}/restore-list` },
    ];
    const workFiles = [
      {
        name: "restore-list",
        content: [...request.backups, ...request.segments].map((stored) => stored.file).join("\n"),
      },
    ];
    const access = accessVariables("DATABASE", request.database);
    // The highest version that wrote the chains, by the fake's order: by family, then as text.
    const writtenBy = [...request.writtenBy].sort().at(-1) ?? request.version;
    const imageCheck = task("check-image", "check-image", {
      variables: [{ name: "WRITTEN_BY", value: writtenBy }],
      network: false,
    });
    if (capabilities.restoreMode === "prepare-storage") {
      return {
        imageCheck,
        workFiles,
        phases: [
          {
            when: "before-start",
            tasks: [
              task("reconstruct", "reconstruct", {
                variables: files,
                dataVolumePath: request.dataPath,
                workPath: request.workPath,
                network: false,
              }),
            ],
          },
          { when: "after-start", tasks: [task("finish", "finish", { variables: access })] },
        ],
      };
    }
    const both = [...files, ...access];
    return {
      imageCheck,
      workFiles,
      phases: [
        {
          when: "after-start",
          tasks: [
            task("load", "load", { variables: both, workPath: request.workPath }),
            task("replay", "replay", { variables: both, workPath: request.workPath, after: ["load"] }),
          ],
        },
      ],
    };
  }

  copyBackCheck(restored: DatabaseAccess, original: DatabaseAccess, workPath: string): JobTask {
    return task(COPY_BACK_CHECK_TASK, "copy-back-check", {
      variables: [...accessVariables("RESTORED", restored), ...accessVariables("ORIGINAL", original)],
      workPath,
    });
  }

  /** Reads the last report line of {@link fakeCopyBackCheckOutput}. */
  readCopyBackCheck(output: readonly string[]): CopyBackCheck {
    const line = output.findLast((candidate) => candidate.startsWith(`${FAKE_COPY_BACK_CHECK} `));
    if (line === undefined) throw new UnreadableCheckError();
    return JSON.parse(line.slice(FAKE_COPY_BACK_CHECK.length + 1)) as CopyBackCheck;
  }

  copyBack(restored: DatabaseAccess, original: DatabaseAccess, expected: CopyBackExpectation): readonly JobTask[] {
    return [
      task("copy-back", "copy-back", {
        variables: [
          ...accessVariables("RESTORED", restored),
          ...accessVariables("ORIGINAL", original),
          { name: "EXPECTED_DIGEST", value: expected.removedDigest },
          { name: "COPY_AGAIN", value: expected.copyAgain === true ? "1" : "0" },
        ],
      }),
    ];
  }

  copyBackMarksCleared(restoredHost: string, original: DatabaseAccess): readonly JobTask[] {
    return [
      task("copy-back-marks-cleared", "copy-back-marks-cleared", {
        variables: [...accessVariables("ORIGINAL", original), { name: "RESTORED_HOST", value: restoredHost }],
      }),
    ];
  }

  restoreSummary(database: DatabaseAccess): JobTask {
    return task("restore-summary", "restore-summary", { variables: accessVariables("DATABASE", database) });
  }

  waitUntilReady(database: DatabaseAccess): JobTask {
    return task("wait-until-ready", "wait-until-ready", { variables: accessVariables("DATABASE", database) });
  }

  compare(a: LogPosition, b: LogPosition): number {
    const left = parsePosition(a);
    const right = parsePosition(b);
    if (left.lineage !== right.lineage) {
      throw new Error("Positions of two lineages do not compare.");
    }
    return left.index - right.index;
  }

  continues(end: LogPosition, start: LogPosition): boolean {
    const left = parsePosition(end);
    const right = parsePosition(start);
    return left.lineage === right.lineage && left.index === right.index;
  }

  /** The lines of a version after `from`: one line per change from `start`. */
  segmentPiece(content: Uint8Array, start: LogPosition, from: LogPosition): Promise<Uint8Array> {
    try {
      const first = parsePosition(start);
      const cut = parsePosition(from);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(content);
      if (text !== "" && !text.endsWith("\n")) {
        throw new Error("Not the content of a segment of the fake engine.");
      }
      const lines = text === "" ? [] : text.slice(0, -1).split("\n");
      const offset = cut.index - first.index;
      if (cut.lineage !== first.lineage || offset < 0 || offset > lines.length) {
        throw new Error("A piece starts inside the version, from its start to its end.");
      }
      return Promise.resolve(
        new TextEncoder().encode(
          lines
            .slice(offset)
            .map((line) => `${line}\n`)
            .join(""),
        ),
      );
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Gives the segments from the one that holds `from`: each complete one once, the current one each time it grows,
   * then waits for the database to write more, until `stop`, all in the lineage of `from`, or the one the database
   * follows without it. Once the database has left that lineage, it gives what remains of it, then fails with a
   * {@link LineageEndedError}, unless `endsLineageWith` makes a running capture fail at once with another error. A
   * segment's content is readable only until the next one is asked for.
   */
  capture(access: DatabaseAccess, from?: LogPosition): LogCapture {
    const database = this.database(access.host);
    const perSegment = this.#changesPerSegment;
    const readsTimes = this.#readsChangeTimes;
    const provesFirstStart = this.#provesFirstChangeStart;
    const now = this.#now;
    const lineage = from === undefined ? database.lineage : asLineage(parsePosition(from).lineage);
    if (database.changesOf(lineage) === undefined) {
      throw new Error("The capture starts from a position of a lineage the database never followed.");
    }
    const failsAtEnd = this.#endsLineageWith === "failure" && database.lineage === lineage;
    // Once a loss is cleared, the database holds nothing before it: a capture from an earlier position of the lineage
    // starts where the database holds log again, as PostgreSQL's slot, created again, starts from the current position.
    const fromIndex =
      from === undefined
        ? database.heldFrom
        : lineage === database.lineage
          ? Math.max(parsePosition(from).index, database.heldFrom)
          : parsePosition(from).index;
    const firstNumber = Math.floor(fromIndex / perSegment);
    // Started from inside a segment, the capture gives it again only once it holds more than the position.
    const inside = fromIndex - firstNumber * perSegment;
    let withoutTimes = this.#resumesWithoutChangeTimes && from !== undefined;
    let stopped = false;
    async function* segments(): AsyncGenerator<Segment> {
      let number = firstNumber;
      let given = inside;
      let firstReceived: Date | undefined;
      await Promise.resolve();
      while (!stopped) {
        if (!database.up) {
          throw new Error("The database does not answer.");
        }
        const following = database.lineage === lineage;
        if (!following && failsAtEnd) {
          throw new Error("The capture lost the database.");
        }
        const first = number * perSegment;
        const times = (database.changesOf(lineage) ?? []).slice(first, first + perSegment);
        const [earliest, latest] = [times[0], times.at(-1)];
        if (times.length > given && earliest !== undefined && latest !== undefined) {
          const received = now();
          firstReceived ??= received;
          given = times.length;
          const complete = times.length === perSegment;
          let gone = false;
          const segment: Segment = {
            name: `segment-${String(number).padStart(DIGITS, "0")}`,
            lineage,
            start: positionText(lineage, first),
            end: positionText(lineage, first + times.length),
            received: timeRange(firstReceived, new Date(Math.max(received.getTime(), firstReceived.getTime()))),
            ...(readsTimes && !withoutTimes
              ? { changes: changeTimes(earliest, latest, provesFirstStart || number > firstNumber) }
              : {}),
            complete,
            content: segmentContent(
              times.map((time) => time.toISOString()),
              () => gone,
            ),
          };
          withoutTimes = false;
          try {
            yield segment;
          } finally {
            gone = true;
          }
          if (complete) {
            number++;
            given = 0;
            firstReceived = undefined;
          }
          continue;
        }
        if (!following) {
          throw new LineageEndedError(lineage);
        }
        if (database.lostLog) {
          throw new LogLostError();
        }
        await database.nextChange();
      }
    }
    return {
      segments: segments(),
      stop() {
        stopped = true;
        database.wake();
        return Promise.resolve();
      },
    };
  }

  /**
   * A backup of every change made so far. It starts at its own checkpoint, the position when it is taken, and is
   * consistent at the position when its content has been read to the end, when its bounds settle.
   */
  backup(access: DatabaseAccess, kind: BackupKind, previous?: BackupBounds): Backup {
    const database = this.database(access.host);
    const capabilities = this.#capabilities;
    const engineVersion = this.#versions[0] ?? "1";
    if (kind === "incremental") {
      if (!capabilities.incrementalBackups || previous?.basis === undefined) {
        throw new Error("An incremental backup needs an engine that takes them and the basis of the previous one.");
      }
      const basis = JSON.parse(new TextDecoder().decode(previous.basis)) as { lineage?: string };
      if (basis.lineage !== database.lineage) {
        throw new Error("An incremental backup builds on a backup of the same lineage.");
      }
    }
    if (!database.up) {
      throw new Error("The database does not answer.");
    }
    const now = this.#now;
    const startedAt = now();
    const lineage = database.lineage;
    const start = positionText(lineage, database.changes.length);
    let settle: (bounds: BackupBounds) => void = () => undefined;
    const bounds = new Promise<BackupBounds>((resolve) => {
      settle = resolve;
    });
    let sent = false;
    const content = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(new TextEncoder().encode(JSON.stringify(database.changes.map((t) => t.toISOString()))));
          return;
        }
        controller.close();
        const end = positionText(lineage, database.changes.length);
        settle({
          kind,
          lineage,
          engineVersion,
          start,
          end,
          times: timeRange(startedAt, new Date(Math.max(now().getTime(), startedAt.getTime()))),
          ...(capabilities.incrementalBackups
            ? { basis: new TextEncoder().encode(JSON.stringify({ lineage, end })) }
            : {}),
        });
      },
    });
    return { kind, form: capabilities.backupForm, content, bounds };
  }

  ready(access: DatabaseAccess): Promise<boolean> {
    return Promise.resolve(this.find(access.host)?.up === true);
  }

  release(access: DatabaseAccess): Promise<void> {
    this.database(access.host).holdsLog = false;
    return Promise.resolve();
  }

  retainedLog(access: DatabaseAccess): Promise<number | undefined> {
    const database = this.database(access.host);
    return Promise.resolve(database.holdsLog ? database.retainedBytes : undefined);
  }

  /**
   * Clears a loss: a capture without a position then starts from the changes made after it. As PostgreSQL drops and
   * creates its slot again whether or not it lost log, it always starts again from the current position.
   */
  clearLostLog(access: DatabaseAccess): Promise<void> {
    const database = this.database(access.host);
    database.lostLog = false;
    database.heldFrom = database.changes.length;
    return Promise.resolve();
  }

  /**
   * The settings that run a command, which `restoredStartup` left out of a copy's start-up, given back from the
   * original's, in its channel. Refuses what `restoredStartup` refuses.
   */
  workingStartup(original: RenderedSettings): RenderedSettings {
    const items = original.channel === "arguments" ? original.arguments : original.lines;
    const settings = this.parseRendered(original);
    if (settings.length !== items.length || (original.channel === "arguments" && original.command !== undefined)) {
      throw new UnreadableStartupError();
    }
    return this.renderSettings(
      settings.filter((setting) => FAKE_COMMAND_SETTINGS.includes(setting.name)),
      original.channel,
    );
  }

  workingSettings(copy: DatabaseAccess, original: DatabaseAccess): JobTask {
    return task("working-settings", "working-settings", {
      image: "agent",
      variables: [...accessVariables("COPY", copy), ...accessVariables("ORIGINAL", original)],
    });
  }

  /**
   * Reads the lines of {@link fakeWorkingSettingsOutput}: `given-back <setting>`, `kept-off <setting> <reason>`,
   * `refused <code> [name]`, then `done`, which a complete report ends with unless it refused.
   */
  readWorkingSettings(output: readonly string[]): WorkingSettingsReport {
    const givenBack: string[] = [];
    const keptOff: { setting: string; reason: KeptOffReason }[] = [];
    const refused: WorkingRefusal[] = [];
    let done = false;
    for (const line of output) {
      const [kind, first, second] = line.trim().split(/\s+/u);
      if (kind === "given-back" && first !== undefined) givenBack.push(first);
      if (kind === "kept-off" && first !== undefined && second !== undefined) {
        keptOff.push({ setting: first, reason: second as KeptOffReason });
      }
      if (kind === "refused" && first !== undefined) {
        refused.push({ code: first as WorkingRefusalCode, ...(second === undefined ? {} : { name: second }) });
      }
      if (kind === "done") done = true;
    }
    if (!done && refused.length === 0) throw new UnreadableWorkingSettingsError();
    return { givenBack, keptOff, subscriptionsDisabled: [], refused };
  }
}

/** The output of the fake engine's task that gives a copy its settings back, as `readWorkingSettings` reads it. */
export function fakeWorkingSettingsOutput(report: Omit<WorkingSettingsReport, "subscriptionsDisabled">): string[] {
  return [
    ...report.givenBack.map((setting) => `given-back ${setting}`),
    ...report.keptOff.map(({ setting, reason }) => `kept-off ${setting} ${reason}`),
    ...report.refused.map(({ code, name }) => `refused ${code}${name === undefined ? "" : ` ${name}`}`),
    ...(report.refused.length === 0 ? ["done"] : []),
  ];
}

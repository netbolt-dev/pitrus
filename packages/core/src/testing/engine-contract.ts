// The contract of the engine seam (docs/adr/0006-engine-seam.md), which the fake engine and each real engine replay.
// The subject is a running database of the engine, already activated, and a way to run a task against it.

import {
  type DatabaseAccess,
  type DatabaseAccount,
  type CopyContext,
  type Engine,
  type Lineage,
  LineageEndedError,
  LogLostError,
  type LogPosition,
  type RenderedSettings,
  type RestoreRequest,
  type Segment,
  type StartupSetting,
  UnreadableImageError,
  UnreadableStartupError,
} from "../seams/engine.js";
import { COPY_BACK_CHECK_TASK } from "../seams/copy-back.js";
import type { JobTask } from "../seams/jobs.js";
import { Secret } from "../seams/values.js";
import { type ContractCheck, ensure } from "./contract.js";

/** What the tests of an engine prepare for its contract. */
export interface EngineContractSubject {
  readonly engine: Engine;
  /** A version the engine supports, which the database runs. */
  readonly version: string;
  /**
   * Two other versions the engine supports: one of the family of `version`, as after a minor upgrade, and one of
   * another family.
   */
  readonly versions: { readonly sameFamily: string; readonly otherFamily: string };
  /** The database through its main account. */
  readonly main: DatabaseAccess;
  /** The replication account its activation created, with which the agent reaches it. */
  readonly replication: DatabaseAccount;
  /** A start-up setting the engine knows and the database does not have in effect. */
  readonly unsetSetting: StartupSetting;
  /**
   * A start-up setting the engine knows, at the value the database holds by default, which nothing sets: a check of
   * it answers no, as after deactivation removed it.
   */
  readonly defaultSetting: StartupSetting;
  /**
   * A database whose start-up sets none of the settings of the activation notes, reached by `access` as the main
   * account: `set` puts a setting in its configuration files, as an administrator of the database would, at a value
   * that changes nothing of its running, and returns once it is in effect; with `false`, removes it from them again.
   */
  readonly settingsInFiles: {
    readonly access: DatabaseAccess;
    set(setting: string, set: boolean): Promise<void>;
  };
  /** Makes one change in the database, and returns once it is committed. */
  write(): Promise<void>;
  /** Makes enough changes to complete the current segment of the log, and returns once it is complete. */
  fillSegment(): Promise<void>;
  /** Runs a task the engine wrote, on its image, next to the database, and returns its exit code. */
  runTask(task: JobTask): Promise<number>;
  /** How long a capture may take to give what the check waits for. Default: 60 seconds. */
  readonly timeoutMs?: number;
  /**
   * Samples of start-up settings, as a platform reports them, for the start-up of a restored copy
   * (`restoredStartup`): some that hold a setting that runs a command, each with that setting's item, which the copy
   * must not keep; and some the engine cannot read or neutralize, such as a command of the user's own. All are read
   * for a copy in `copy`, an image and a data path the engine reads; `otherImage` is one whose entry point it does
   * not know, which it refuses as an image (`UnreadableImageError`) whatever the start-up.
   */
  readonly startup: {
    readonly copy: CopyContext;
    readonly otherImage: string;
    readonly withCommand: readonly StartupSample[];
    readonly unreadable: readonly RenderedSettings[];
  };
  /**
   * Another running database of the engine, already activated, that the check of the end of a lineage makes leave its
   * lineage, so that the other checks keep theirs.
   */
  readonly lineageEnd: LineageEndSubject;
  /**
   * Another running database of the engine, already activated, that the check of lost log makes drop the log it holds
   * for the agent.
   */
  readonly logLoss: LogLossSubject;
}

/** A database the contract may make drop the log it holds for the agent. */
export interface LogLossSubject {
  /** The database as the agent reaches it, through the replication account. */
  readonly access: DatabaseAccess;
  /** Makes one change in the database, and returns once it is committed. */
  write(): Promise<void>;
  /**
   * Makes the database drop log it holds for the agent, past its limit, while no capture runs, and returns once it
   * has.
   */
  dropHeldLog(): Promise<void>;
}

/** Start-up settings that hold a setting that runs a command, and that setting's item. */
export interface StartupSample {
  readonly original: RenderedSettings;
  readonly commandItem: string;
}

/** A database the contract may make leave its lineage. */
export interface LineageEndSubject {
  /** The database as the agent reaches it, through the replication account. */
  readonly access: DatabaseAccess;
  /** Makes one change in the database, and returns once it is committed. */
  write(): Promise<void>;
  /**
   * Makes the database leave its lineage for a new one, as a promotion or a restore does (a restart included), and
   * returns once it follows the new one and answers.
   */
  leaveLineage(): Promise<void>;
}

const TASK_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** The items of start-up settings, the command's words included. */
function itemsOf(settings: RenderedSettings): readonly string[] {
  return settings.channel === "arguments" ? [...(settings.command ?? []), ...settings.arguments] : settings.lines;
}

function agentAccess(subject: EngineContractSubject): DatabaseAccess {
  return { ...subject.main, account: subject.replication.account, password: subject.replication.password };
}

/** A task is well formed, and carries every password it is given as a secret variable, never as plain text. */
function checkTask(task: JobTask, what: string, passwords: readonly Secret[]): void {
  ensure(TASK_NAME.test(task.name), `${what}: the task name ${task.name} is not lower-case words and hyphens.`);
  ensure(task.script.trim().length > 0, `${what}: the task ${task.name} has no script.`);
  for (const password of passwords) {
    const text = password.reveal();
    ensure(!task.script.includes(text), `${what}: the task ${task.name} has a password in its script.`);
    ensure(
      task.variables.every((v) => v.value instanceof Secret || !v.value.includes(text)),
      `${what}: the task ${task.name} has a password in a variable that is not secret.`,
    );
    ensure(
      (task.files ?? []).every((file) => !file.content.includes(text)),
      `${what}: the task ${task.name} has a password in a file.`,
    );
  }
  const paths = (task.files ?? []).map((file) => file.path);
  ensure(
    paths.every((path) => TASK_FILE_PATH.test(path) && !path.split("/").includes("..")),
    `${what}: the task ${task.name} reads a file at a path that is not plain and absolute.`,
  );
  ensure(new Set(paths).size === paths.length, `${what}: the task ${task.name} reads two files at one path.`);
  const volumes = [task.workPath, task.dataVolumePath].filter((path) => path !== undefined);
  ensure(
    paths.every((path) => volumes.every((volume) => path !== volume && !path.startsWith(`${volume}/`))),
    `${what}: the task ${task.name} reads a file inside one of its volumes.`,
  );
}

/** A path a task reads a file at. */
const TASK_FILE_PATH = /^\/[A-Za-z0-9._/-]+$/u;

async function readAll(stream: ReadableStream<Uint8Array>): Promise<number> {
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.length;
  }
  return length;
}

async function bytesOf(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return joined(chunks);
}

function joined(chunks: readonly Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** A capture that gave nothing more in time. */
class CaptureTimeout extends Error {
  constructor() {
    super("The capture gave nothing more in time.");
    this.name = "CaptureTimeout";
  }
}

/** The next value of an iterator, or a failure once the time is up. */
async function nextWithin<T>(iterator: AsyncIterator<T>, timeoutMs: number): Promise<IteratorResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new CaptureTimeout());
    }, timeoutMs);
  });
  try {
    return await Promise.race([iterator.next(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reads a capture until it fails, ends or gives nothing more in time, reading each segment's content before asking for
 * the next one.
 */
async function drain(
  iterator: AsyncIterator<Segment>,
  timeoutMs: number,
): Promise<{ segments: Segment[]; ended: "done" | "timeout" | "error"; error?: unknown }> {
  const segments: Segment[] = [];
  for (;;) {
    let next: IteratorResult<Segment>;
    try {
      next = await nextWithin(iterator, timeoutMs);
    } catch (error) {
      if (error instanceof CaptureTimeout) return { segments, ended: "timeout" };
      return { segments, ended: "error", error };
    }
    if (next.done === true) return { segments, ended: "done" };
    segments.push(next.value);
    await readAll(next.value.content);
  }
}

/** Captures the log until it has given three segments of different names, then stops the capture. */
async function captureSegments(subject: EngineContractSubject): Promise<Segment[]> {
  const capture = subject.engine.capture(agentAccess(subject));
  const iterator = capture.segments[Symbol.asyncIterator]();
  const segments: Segment[] = [];
  try {
    while (new Set(segments.map((segment) => segment.name)).size < 3) {
      const next = await nextWithin(iterator, subject.timeoutMs ?? 60_000);
      ensure(next.done !== true, "The capture ended without being stopped.");
      segments.push(next.value);
      await readAll(next.value.content);
    }
  } finally {
    await capture.stop();
    await iterator.return?.();
  }
  return segments;
}

/** The properties every engine has. */
export const engineContract: readonly ContractCheck<EngineContractSubject>[] = [
  {
    name: "supports its version and states coherent capabilities",
    run(subject) {
      ensure(subject.engine.supports(subject.version), "The engine does not support the subject's version.");
      const capabilities = subject.engine.capabilities(subject.version);
      ensure(
        !capabilities.incrementalBackups || capabilities.backupForm === "physical",
        "Incremental backups are physical: the log is the increment of a logical backup.",
      );
      const { engine, version, versions } = subject;
      ensure(
        engine.supports(versions.sameFamily) && engine.supports(versions.otherFamily),
        "The engine does not support the subject's other versions.",
      );
      ensure(
        engine.versionFamily(version) === engine.versionFamily(versions.sameFamily),
        "Two versions of one family are told apart: a minor upgrade would cost a full backup.",
      );
      ensure(
        engine.versionFamily(version) !== engine.versionFamily(versions.otherFamily),
        "Two versions of different families are one: a chain would go on across a change of format.",
      );
      return Promise.resolve();
    },
  },
  {
    name: "renders start-up settings for both channels",
    run(subject) {
      const settings = [subject.unsetSetting];
      const asArguments = subject.engine.renderSettings(settings, "arguments");
      const asFile = subject.engine.renderSettings(settings, "configuration-file");
      ensure(asArguments.channel === "arguments" && asArguments.arguments.length > 0, "No start-up arguments.");
      ensure(asFile.channel === "configuration-file" && asFile.lines.length > 0, "No configuration file lines.");
      return Promise.resolve();
    },
  },
  {
    name: "writes well-formed tasks that carry passwords as secrets",
    run(subject) {
      const { engine } = subject;
      const main = subject.main;
      const agent = agentAccess(subject);
      const passwords = [main.password, agent.password];
      const activation = engine.activation({ version: subject.version, main, replication: subject.replication });
      for (const task of activation.tasks) checkTask(task, "activation", passwords);
      checkTask(engine.checkSettings(main, activation.settings), "checkSettings", passwords);
      checkTask(engine.checkVersion(main, subject.version), "checkVersion", passwords);
      const notes = engine.activationNotes(main);
      for (const { task } of notes) checkTask(task, "activationNotes", passwords);
      ensure(new Set(notes.map(({ task }) => task.name)).size === notes.length, "Two note tasks share a name.");
      checkTask(engine.restoreSummary(main), "restoreSummary", passwords);
      checkTask(engine.waitUntilReady(main), "waitUntilReady", passwords);
      checkTask(engine.copyBackCheck(main, agent, "/work"), "copyBackCheck", passwords);
      ensure(
        engine.copyBackCheck(main, agent, "/work").name === COPY_BACK_CHECK_TASK,
        "The task of a copy-back check is not named COPY_BACK_CHECK_TASK.",
      );
      for (const task of engine.copyBack(main, agent, { removedDigest: "0".repeat(32) }))
        checkTask(task, "copyBack", passwords);
      for (const task of engine.copyBackMarksCleared(agent.host, main))
        checkTask(task, "copyBackMarksCleared", passwords);
      return Promise.resolve();
    },
  },
  {
    name: "places restore phases as its restore mode says, sharing the work volume",
    run(subject) {
      const { restoreMode } = subject.engine.capabilities(subject.version);
      const request: RestoreRequest = {
        version: subject.version,
        writtenBy: [subject.version],
        leftOut: [],
        target: new Date(),
        database: subject.main,
        dataPath: "/data",
        workPath: "/work",
        startup: { channel: "arguments", arguments: [] },
        backups: [],
        segments: [],
      };
      const plan = subject.engine.restore(request);
      ensure(plan.phases.length > 0, "A restore has at least one phase.");
      const check = plan.imageCheck;
      checkTask(check, "restore, imageCheck", [subject.main.password]);
      ensure(check.image === "database", "The image check does not run on the database image.");
      ensure(
        check.dataVolumePath === undefined && check.workPath === undefined && !check.network,
        "The image check mounts a volume or reaches the network.",
      );
      const tasks = plan.phases.flatMap((phase) => phase.tasks);
      for (const phase of plan.phases) {
        for (const task of phase.tasks) {
          checkTask(task, `restore, ${phase.when}`, [subject.main.password]);
          if (phase.when === "before-start") {
            ensure(task.dataVolumePath === request.dataPath, "A task before the first start mounts the data volume.");
          } else {
            ensure(task.dataVolumePath === undefined, "A task after the first start does not mount the data volume.");
          }
          ensure(task.workPath === undefined || task.workPath === request.workPath, "The work volume is misplaced.");
        }
      }
      ensure(
        tasks.some((task) => task.workPath === request.workPath),
        "No task reads the work volume.",
      );
      const before = plan.phases.some((phase) => phase.when === "before-start" && phase.tasks.length > 0);
      ensure(
        before === (restoreMode === "prepare-storage"),
        "Only an engine that prepares storage works before start.",
      );
      return Promise.resolve();
    },
  },
  {
    name: "runs its activation tasks again without change, and checks the settings in effect",
    async run(subject) {
      const { engine } = subject;
      const activation = engine.activation({
        version: subject.version,
        main: subject.main,
        replication: subject.replication,
      });
      for (const task of activation.tasks) {
        ensure((await subject.runTask(task)) === 0, `The activation task ${task.name} does not run again.`);
      }
      const check = engine.checkSettings(subject.main, activation.settings);
      ensure((await subject.runTask(check)) === 0, "The settings of activation are not found in effect.");
      const unset = engine.checkSettings(subject.main, [...activation.settings, subject.unsetSetting]);
      ensure((await subject.runTask(unset)) !== 0, "A setting not in effect is found in effect.");
      const defaulted = engine.checkSettings(subject.main, [subject.defaultSetting]);
      ensure(
        (await subject.runTask(defaulted)) !== 0,
        "A setting at its default, which nothing sets, is found in effect.",
      );
      ensure((await subject.runTask(engine.waitUntilReady(subject.main))) === 0, "The database is not found ready.");
      ensure(
        (await subject.runTask(engine.checkVersion(subject.main, subject.versions.sameFamily))) === 0,
        "The database is not found to run a version of its own family.",
      );
      ensure(
        (await subject.runTask(engine.checkVersion(subject.main, subject.versions.otherFamily))) === 1,
        "The database is found to run a version of another family.",
      );
      for (const { task, note } of engine.activationNotes(subject.main)) {
        ensure((await subject.runTask(task)) === 0, `A database without ${note.setting} in its files raises a note.`);
      }
      const { settingsInFiles } = subject;
      const [first] = engine.activationNotes(settingsInFiles.access);
      if (first !== undefined) {
        ensure((await subject.runTask(first.task)) === 0, `A database without ${first.note.setting} raises a note.`);
        await settingsInFiles.set(first.note.setting, true);
        try {
          ensure(
            (await subject.runTask(first.task)) === 1,
            `A database with ${first.note.setting} in its files raises no note.`,
          );
        } finally {
          await settingsInFiles.set(first.note.setting, false);
        }
        ensure(
          (await subject.runTask(first.task)) === 0,
          `${first.note.setting}, removed from the files, still notes.`,
        );
      }
      ensure((await subject.runTask(engine.restoreSummary(subject.main))) === 0, "The summary task fails.");
    },
  },
  {
    name: "captures the log in contiguous segments of one lineage, the current one given again as it grows",
    async run(subject) {
      await subject.write();
      await subject.fillSegment();
      await subject.fillSegment();
      await subject.write();
      const segments = await captureSegments(subject);
      const names = [...new Set(segments.map((segment) => segment.name))];
      ensure(names.length >= 3, "The capture gave fewer than three segments.");
      const first = segments[0];
      ensure(first !== undefined, "The capture gave no segment.");
      for (const [index, segment] of segments.entries()) {
        ensure(segment.lineage === first.lineage, "A capture changed lineage.");
        ensure(subject.engine.compare(segment.start, segment.end) <= 0, "A segment ends before it starts.");
        const changes = segment.changes;
        ensure(changes?.start === undefined || changes.start <= changes.end, "A segment's change times are reversed.");
        const previous = segments[index - 1];
        if (previous === undefined) continue;
        ensure(previous.received.end <= segment.received.end, "Segments are received back in time.");
        if (previous.name === segment.name) {
          ensure(!previous.complete, "A complete segment is given again.");
          ensure(previous.start === segment.start, "A segment given again does not start at the same place.");
          ensure(subject.engine.compare(previous.end, segment.end) <= 0, "A segment given again is shorter.");
        } else {
          ensure(previous.complete, "A segment is left partial before the next one.");
          ensure(subject.engine.continues(previous.end, segment.start), "Two segments of a capture leave a gap.");
          // A check of continuity that accepts anything would let a gap through: a segment that holds log does not
          // follow the previous one from its own end.
          ensure(
            subject.engine.compare(segment.start, segment.end) === 0 ||
              !subject.engine.continues(previous.end, segment.end),
            "The engine finds no gap where a segment's worth of log is missing.",
          );
          const before = previous.changes;
          ensure(
            before === undefined || changes?.start === undefined || before.end <= changes.start,
            "A segment holds a change made before the last change of the previous one.",
          );
        }
      }
    },
  },
  {
    name: "takes a full backup whose bounds follow its content, and an incremental one from its basis",
    async run(subject) {
      const { engine } = subject;
      const capabilities = engine.capabilities(subject.version);
      await subject.write();
      const full = engine.backup(agentAccess(subject), "full");
      ensure(full.kind === "full" && full.form === capabilities.backupForm, "The backup is not of the kind asked.");
      ensure((await readAll(full.content)) > 0, "The backup is empty.");
      const bounds = await full.bounds;
      ensure(bounds.kind === "full", "The bounds are of another kind.");
      ensure(engine.compare(bounds.start, bounds.end) <= 0, "The backup ends before it starts.");
      ensure(bounds.times.start <= bounds.times.end, "The backup's times are reversed.");
      ensure((bounds.basis !== undefined) === capabilities.incrementalBackups, "A basis without incremental backups.");
      if (!capabilities.incrementalBackups) return;
      await subject.write();
      const incremental = engine.backup(agentAccess(subject), "incremental", bounds);
      await readAll(incremental.content);
      const next = await incremental.bounds;
      ensure(next.lineage === bounds.lineage, "An incremental backup changed lineage.");
      ensure(engine.compare(bounds.end, next.start) <= 0, "An incremental backup starts before the previous end.");
      ensure(engine.compare(next.start, next.end) <= 0, "The incremental backup ends before it starts.");
    },
  },
  {
    name: "starts a restored copy without the settings that run commands, and refuses a start-up it cannot read",
    run(subject) {
      const { engine } = subject;
      const { withCommand, unreadable } = subject.startup;
      ensure(withCommand.length > 0 && unreadable.length > 0, "The contract needs samples of start-up.");
      for (const { original, commandItem } of withCommand) {
        ensure(itemsOf(original).includes(commandItem), "A sample does not hold the setting that runs a command.");
        const copy = engine.restoredStartup(original, subject.startup.copy);
        ensure(copy.channel === original.channel, "The copy's start-up is in another channel.");
        ensure(!itemsOf(copy).includes(commandItem), "The copy keeps a setting that runs a command.");
      }
      // A start-up it cannot read, on an image it reads; and one it reads, on an image it does not: each refused for
      // what the person must change, the start-up or the image.
      const samples = [
        ...unreadable.map((original) => ({ original, copy: subject.startup.copy, image: false })),
        ...withCommand.map(({ original }) => ({
          original,
          copy: { ...subject.startup.copy, image: subject.startup.otherImage },
          image: true,
        })),
      ];
      for (const { original, copy, image } of samples) {
        let refused: UnreadableStartupError | undefined;
        try {
          engine.restoredStartup(original, copy);
        } catch (error) {
          if (error instanceof UnreadableStartupError) refused = error;
        }
        ensure(
          refused !== undefined,
          "A start-up the engine cannot read is not refused with an UnreadableStartupError.",
        );
        ensure(
          refused instanceof UnreadableImageError === image,
          image
            ? "An image whose entry point the engine does not know is not refused with an UnreadableImageError."
            : "A start-up the engine cannot read, on an image it reads, is refused as an image.",
        );
        // The message reaches the person: it quotes no item of the start-up and no value of its environment, which
        // may hold a secret.
        const { message } = refused;
        const words = [
          ...itemsOf(original),
          ...(original.environment ?? []).map((variable) => variable.value.reveal()),
        ];
        const quoted = words.filter((item) => item.length > 3 && message.includes(item));
        ensure(quoted.length === 0, "The refusal of a start-up quotes an item of it.");
      }
      return Promise.resolve();
    },
  },
  {
    name: "answers when the database runs",
    async run(subject) {
      ensure(await subject.engine.ready(agentAccess(subject)), "The running database does not answer.");
    },
  },
  {
    name: "cuts a version of the current segment into a piece that the version before it joins (docs/adr/0062)",
    async run(subject) {
      const { engine } = subject;
      const capture = engine.capture(agentAccess(subject));
      const iterator = capture.segments[Symbol.asyncIterator]();
      const versions = new Map<string, { segment: Segment; bytes: Uint8Array }>();
      let pair: [{ segment: Segment; bytes: Uint8Array }, { segment: Segment; bytes: Uint8Array }] | undefined;
      try {
        for (let attempt = 0; attempt < 20 && pair === undefined; attempt++) {
          await subject.write();
          const next = await nextWithin(iterator, subject.timeoutMs ?? 60_000);
          ensure(next.done !== true, "The capture ended without being stopped.");
          const version = { segment: next.value, bytes: await bytesOf(next.value.content) };
          if (version.segment.complete) continue;
          const earlier = versions.get(version.segment.name);
          if (earlier !== undefined && engine.compare(version.segment.end, earlier.segment.end) > 0) {
            pair = [earlier, version];
          } else {
            versions.set(version.segment.name, version);
          }
        }
      } finally {
        await capture.stop();
        await iterator.return?.();
      }
      ensure(pair !== undefined, "The capture gave no two versions of the current segment, the second longer.");
      const [earlier, later] = pair;
      const { start } = later.segment;
      ensure(earlier.segment.start === start, "Two versions of one segment start at different positions.");
      const piece = await engine.segmentPiece(later.bytes, start, earlier.segment.end);
      // The earlier version and the piece, end to end, hold what the later version holds after the cut.
      const again = await engine.segmentPiece(joined([earlier.bytes, piece]), start, earlier.segment.end);
      ensure(sameBytes(again, piece), "The version before, followed by the piece, does not read as the later version.");
      const whole = await engine.segmentPiece(joined([earlier.bytes, piece]), start, start);
      ensure(
        sameBytes(whole, await engine.segmentPiece(later.bytes, start, start)),
        "The version before, followed by the piece, does not read as the later version from the segment's start.",
      );
      // A piece cut at the version's end holds no change: joined to the version, it reads as the version alone.
      const empty = await engine.segmentPiece(earlier.bytes, start, earlier.segment.end);
      ensure(
        sameBytes(
          await engine.segmentPiece(joined([earlier.bytes, empty]), start, start),
          await engine.segmentPiece(earlier.bytes, start, start),
        ),
        "A piece cut at the end of a version holds a change.",
      );
      let refused = false;
      try {
        await engine.segmentPiece(earlier.bytes, start, later.segment.end);
      } catch {
        refused = true;
      }
      ensure(refused, "A piece that starts after the end of the version is not refused.");
    },
  },
  {
    name: "keeps a segment readable while the database writes more, until the next one is asked for",
    async run(subject) {
      await subject.write();
      const capture = subject.engine.capture(agentAccess(subject));
      const iterator = capture.segments[Symbol.asyncIterator]();
      try {
        const next = await nextWithin(iterator, subject.timeoutMs ?? 60_000);
        ensure(next.done !== true, "The capture gave no segment.");
        await subject.fillSegment();
        await subject.fillSegment();
        await subject.write();
        let readable = true;
        try {
          await readAll(next.value.content);
        } catch {
          readable = false;
        }
        ensure(readable, "A segment is no longer readable once the database has written more.");
      } finally {
        await capture.stop();
        await iterator.return?.();
      }
    },
  },
  {
    name: "sees the end of a lineage: a capture fails, one started again gives the rest then a LineageEndedError",
    async run(subject) {
      const database = subject.lineageEnd;
      const timeoutMs = subject.timeoutMs ?? 60_000;
      const { engine } = subject;
      await database.write();

      // A running capture fails, with whatever error, once the database has left its lineage.
      const running = engine.capture(database.access);
      const iterator = running.segments[Symbol.asyncIterator]();
      let followed: Lineage;
      let last: Segment;
      let written: LogPosition;
      try {
        const first = await nextWithin(iterator, timeoutMs);
        ensure(first.done !== true, "The capture gave no segment.");
        await readAll(first.value.content);
        followed = first.value.lineage;
        last = first.value;
        written = first.value.end;
        await database.write();
        await database.leaveLineage();
        const rest = await drain(iterator, timeoutMs);
        ensure(rest.ended !== "done", "The capture ended without an error when the database left its lineage.");
        ensure(
          rest.ended !== "timeout",
          "The capture neither failed nor gave more once the database left its lineage.",
        );
        for (const segment of rest.segments) {
          ensure(segment.lineage === followed, "A capture gave a segment of another lineage than the one it followed.");
          last = segment;
        }
      } finally {
        await running.stop();
        await iterator.return?.().catch(() => undefined);
      }

      // A capture started again from the end of the last segment gives the rest of the lineage, then fails with a
      // LineageEndedError naming it.
      const stoppedIn = last;
      const again = engine.capture(database.access, stoppedIn.end);
      const resumed = again.segments[Symbol.asyncIterator]();
      let ended: unknown;
      try {
        const rest = await drain(resumed, timeoutMs);
        ensure(rest.ended !== "done", "A capture of an ended lineage ended without an error.");
        ensure(
          rest.ended !== "timeout",
          "A capture of an ended lineage did not fail with a LineageEndedError in time.",
        );
        ended = rest.error;
        for (const segment of rest.segments) {
          ensure(segment.lineage === followed, "A capture of an ended lineage gave a segment of another lineage.");
          if (segment.name === stoppedIn.name) {
            ensure(
              engine.compare(stoppedIn.end, segment.end) < 0,
              "A capture started again gives the segment it started in, ending at or before where it started.",
            );
          } else if (segment.name !== last.name) {
            ensure(engine.continues(last.end, segment.start), "A capture started again leaves a gap in the lineage.");
          }
          last = segment;
        }
      } finally {
        await again.stop();
        await resumed.return?.().catch(() => undefined);
      }
      ensure(
        ended instanceof LineageEndedError,
        "A capture of an ended lineage did not fail with a LineageEndedError.",
      );
      ensure(ended.lineage === followed, "The LineageEndedError names another lineage than the one that ended.");
      ensure(
        engine.compare(written, last.end) < 0,
        "The change written before the database left its lineage is in no segment of that lineage.",
      );

      // A capture of the new lineage gives only segments of it.
      await database.write();
      const fresh = engine.capture(database.access);
      const next = fresh.segments[Symbol.asyncIterator]();
      try {
        const segment = await nextWithin(next, timeoutMs);
        ensure(segment.done !== true, "A capture of the new lineage gave no segment.");
        ensure(segment.value.lineage !== followed, "A capture of the new lineage gave a segment of the ended one.");
        await readAll(segment.value.content);
      } finally {
        await fresh.stop();
        await next.return?.();
      }
    },
  },
  {
    name: "tells the log it holds for the agent; dropped, a capture gives what it holds then a LogLostError",
    async run(subject) {
      const database = subject.logLoss;
      const timeoutMs = subject.timeoutMs ?? 60_000;
      const { engine } = subject;
      await database.write();

      // A first capture, so that the database holds log for the agent.
      const first = engine.capture(database.access);
      const iterator = first.segments[Symbol.asyncIterator]();
      let last: Segment;
      try {
        const next = await nextWithin(iterator, timeoutMs);
        ensure(next.done !== true, "The capture gave no segment.");
        await readAll(next.value.content);
        last = next.value;
      } finally {
        await first.stop();
        await iterator.return?.();
      }
      if (engine.capabilities(subject.version).logRetention === "held") {
        const held = await engine.retainedLog(database.access);
        ensure(
          held !== undefined && Number.isFinite(held) && held >= 0,
          "The engine does not tell how much log the database holds for the agent.",
        );
      }

      // Started again from where it stopped, past the loss: what it still holds, later than that, then the error.
      await database.dropHeldLog();
      const again = engine.capture(database.access, last.end);
      const resumed = again.segments[Symbol.asyncIterator]();
      let rest: Awaited<ReturnType<typeof drain>>;
      try {
        rest = await drain(resumed, timeoutMs);
      } finally {
        await again.stop();
        await resumed.return?.().catch(() => undefined);
      }
      ensure(rest.ended !== "timeout", "A capture of a database that dropped log did not fail in time.");
      ensure(
        rest.error instanceof LogLostError,
        "A capture of a database that dropped log it held for the agent did not fail with a LogLostError.",
      );
      for (const segment of rest.segments) {
        ensure(
          segment.lineage === last.lineage,
          "A capture gave a segment of another lineage than the one it followed.",
        );
        ensure(engine.compare(last.end, segment.end) < 0, "A capture gave a segment that ends where it started.");
      }

      // Cleared, twice to no further effect, a capture without a position gives the log written since.
      await engine.clearLostLog(database.access);
      await engine.clearLostLog(database.access);
      await database.write();
      const fresh = engine.capture(database.access);
      const next = fresh.segments[Symbol.asyncIterator]();
      try {
        const segment = await nextWithin(next, timeoutMs);
        ensure(segment.done !== true, "A capture after a loss was cleared gave no segment.");
        await readAll(segment.value.content);
      } finally {
        await fresh.stop();
        await next.return?.();
      }
    },
  },
];

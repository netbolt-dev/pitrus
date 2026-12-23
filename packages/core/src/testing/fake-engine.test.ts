import { describe, expect, it } from "vitest";

import {
  type BackupBounds,
  type CopyContext,
  type DatabaseAccess,
  LineageEndedError,
  type LogCapture,
  LogLostError,
  type LogPosition,
  logPosition,
  type RenderedSettings,
  type Segment,
  UnreadableImageError,
  UnreadableStartupError,
} from "../seams/engine.js";
import { Secret } from "../seams/values.js";
import { engineContract, type EngineContractSubject } from "./engine-contract.js";
import { FakeEngine } from "./fake-engine.js";

const main = { host: "db", port: 4000, account: "main", password: Secret.of("main password") };
const replication = { account: "agent", password: Secret.of("replication password") };
const agent = { ...main, ...replication };

/** The versions of the fake engines the contract runs on: two of one family, and one of another. */
const VERSIONS = ["1", "1.1", "2"];

function subjectOf(engine: FakeEngine): EngineContractSubject {
  const database = engine.addDatabase("db");
  const other = engine.addDatabase("other");
  const losing = engine.addDatabase("losing");
  losing.retainedBytes = 4096;
  let lineages = 1;
  database.settingsInEffect = [{ name: "log", value: "on" }];
  database.accounts.add(replication.account);
  database.runs = "1";
  return {
    engine,
    version: "1",
    versions: { sameFamily: "1.1", otherFamily: "2" },
    main,
    replication,
    unsetSetting: { name: "absent", value: "1" },
    defaultSetting: { name: "keep", value: "0" },
    settingsInFiles: {
      access: main,
      set(setting, set) {
        database.commandsInFiles = set
          ? [...database.commandsInFiles, setting]
          : database.commandsInFiles.filter((item) => item !== setting);
        return Promise.resolve();
      },
    },
    write() {
      database.write(new Date());
      return Promise.resolve();
    },
    fillSegment() {
      const per = engine.changesPerSegment;
      const missing = per - (database.changes.length % per);
      for (let i = 0; i < missing; i++) database.write(new Date());
      return Promise.resolve();
    },
    runTask(task) {
      return Promise.resolve(engine.runTask(task));
    },
    timeoutMs: 1_000,
    lineageEnd: {
      access: { ...agent, host: "other" },
      write() {
        other.write(new Date());
        return Promise.resolve();
      },
      leaveLineage() {
        lineages++;
        other.branch(`other-${String(lineages)}`);
        return Promise.resolve();
      },
    },
    logLoss: {
      access: { ...agent, host: "losing" },
      write() {
        losing.write(new Date());
        return Promise.resolve();
      },
      dropHeldLog() {
        losing.dropHeldLog();
        return Promise.resolve();
      },
    },
    startup: {
      copy: { image: "fake-database:1", dataPath: "/data" },
      otherImage: "other-database:1",
      withCommand: [
        {
          original: { channel: "arguments", arguments: ["--log=on", "--on-archive=send"] },
          commandItem: "--on-archive=send",
        },
        {
          original: { channel: "configuration-file", lines: ["log = on", "on-restore = fetch"] },
          commandItem: "on-restore = fetch",
        },
      ],
      unreadable: [
        { channel: "arguments", arguments: ["run-my-own-database"] },
        { channel: "arguments", command: ["my-database", "--serve"], arguments: ["--log=on"] },
      ],
    },
  };
}

describe.each([
  ["preparing storage", () => new FakeEngine({ versions: VERSIONS })],
  [
    "reloading a started database",
    () =>
      new FakeEngine({
        versions: VERSIONS,
        capabilities: { backupForm: "logical", incrementalBackups: false, restoreMode: "reload-started" },
      }),
  ],
  ["without the times of changes", () => new FakeEngine({ versions: VERSIONS, readsChangeTimes: false })],
  [
    "without the start of the first segment's change times",
    () => new FakeEngine({ versions: VERSIONS, provesFirstChangeStart: false }),
  ],
  [
    "failing a capture at once when its lineage ends",
    () => new FakeEngine({ versions: VERSIONS, endsLineageWith: "failure" }),
  ],
  [
    "giving a segment again without change times when a capture starts again",
    () => new FakeEngine({ versions: VERSIONS, resumesWithoutChangeTimes: true }),
  ],
])("the fake engine, %s, keeps the engine contract", (_, make) => {
  const subject = subjectOf(make());
  it.each(engineContract.map((check) => [check.name, check] as const))("%s", async (_name, check) => {
    expect(check.skipped?.(subject)).toBeUndefined();
    await check.run(subject);
  });
});

/** Bounds as an engine without incremental backups gives them. */
function withoutBasis(bounds: BackupBounds): BackupBounds {
  const { basis: _basis, ...rest } = bounds;
  return rest;
}

/** Shifts a fake position by some changes. */
function shifted(position: LogPosition, by: number): LogPosition {
  const slash = position.lastIndexOf("/");
  const index = Number(position.slice(slash + 1)) + by;
  return logPosition(`${position.slice(0, slash)}/${String(index).padStart(12, "0")}`);
}

/** A fake engine whose capture leaves a gap of one position before each segment after the first. */
class GappyEngine extends FakeEngine {
  override capture(...args: Parameters<FakeEngine["capture"]>): LogCapture {
    const capture = super.capture(...args);
    let first: string | undefined;
    async function* segments(): AsyncGenerator<Segment> {
      for await (const segment of capture.segments) {
        first ??= segment.name;
        yield segment.name === first ? segment : { ...segment, start: shifted(segment.start, 1) };
      }
    }
    return { segments: segments(), stop: () => capture.stop() };
  }
}

/** A fake engine whose capture gives each complete segment first partial, one change long, then whole. */
class RegivingEngine extends FakeEngine {
  override capture(...args: Parameters<FakeEngine["capture"]>): LogCapture {
    const capture = super.capture(...args);
    async function* segments(): AsyncGenerator<Segment> {
      for await (const segment of capture.segments) {
        if (segment.complete && segment.start !== segment.end) {
          yield { ...segment, complete: false, end: shifted(segment.start, 1), content: new Blob([]).stream() };
        }
        yield segment;
      }
    }
    return { segments: segments(), stop: () => capture.stop() };
  }
}

/** A fake engine whose capture started again in an ended lineage gives nothing of what remains of it. */
class ForgetfulEngine extends FakeEngine {
  override capture(...args: Parameters<FakeEngine["capture"]>): LogCapture {
    const capture = super.capture(...args);
    const [access, from] = args;
    const database = this.find(access.host);
    const ended = from !== undefined && database !== undefined && !from.startsWith(`${database.lineage}/`);
    async function* segments(): AsyncGenerator<Segment> {
      for await (const segment of capture.segments) {
        if (!ended) yield segment;
      }
    }
    return { segments: segments(), stop: () => capture.stop() };
  }
}

/** A fake engine whose new capture first gives again the last segment of the lineage the database left. */
class LingeringEngine extends FakeEngine {
  #held: Segment | undefined;

  override capture(...args: Parameters<FakeEngine["capture"]>): LogCapture {
    const capture = super.capture(...args);
    const held = (): Segment | undefined => this.#held;
    const hold = (segment: Segment): void => {
      this.#held = segment;
    };
    async function* segments(): AsyncGenerator<Segment> {
      const before = held();
      for await (const segment of capture.segments) {
        if (before !== undefined && before.lineage !== segment.lineage) {
          yield { ...before, content: new Blob([]).stream() };
        }
        hold(segment);
        yield segment;
      }
    }
    return { segments: segments(), stop: () => capture.stop() };
  }
}

/** A fake engine whose capture started from a position first gives the segment that holds it, ending there. */
class ShortResumeEngine extends FakeEngine {
  override capture(...args: Parameters<FakeEngine["capture"]>): LogCapture {
    const capture = super.capture(...args);
    const from = args[1];
    async function* segments(): AsyncGenerator<Segment> {
      let first = from !== undefined;
      for await (const segment of capture.segments) {
        if (first && from !== undefined) {
          first = false;
          const { changes: _changes, ...rest } = segment;
          yield { ...rest, end: from, complete: false, content: new Blob([]).stream() };
        }
        yield segment;
      }
    }
    return { segments: segments(), stop: () => capture.stop() };
  }
}

/** A fake engine whose capture ends silently, as if stopped, when the database leaves its lineage. */
class SilentEndEngine extends FakeEngine {
  override capture(...args: Parameters<FakeEngine["capture"]>): LogCapture {
    const capture = super.capture(...args);
    async function* segments(): AsyncGenerator<Segment> {
      try {
        yield* capture.segments;
      } catch (error) {
        if (!(error instanceof LineageEndedError)) throw error;
      }
    }
    return { segments: segments(), stop: () => capture.stop() };
  }
}

/** A fake engine whose capture lets a segment go as soon as the database writes more, before the next is asked. */
class HastyEngine extends FakeEngine {
  override capture(...args: Parameters<FakeEngine["capture"]>): LogCapture {
    const capture = super.capture(...args);
    const database = this.find(args[0].host);
    const written = (): number => database?.changes.length ?? 0;
    async function* segments(): AsyncGenerator<Segment> {
      for await (const segment of capture.segments) {
        const at = written();
        const content = segment.content;
        yield {
          ...segment,
          content: new ReadableStream<Uint8Array>(
            {
              async pull(controller) {
                if (written() !== at) {
                  controller.error(new Error("Gone."));
                  return;
                }
                for await (const chunk of content) controller.enqueue(chunk);
                controller.close();
              },
            },
            { highWaterMark: 0 },
          ),
        };
      }
    }
    return { segments: segments(), stop: () => capture.stop() };
  }
}

describe("the engine contract", () => {
  it("catches a capture that ends without an error when the database leaves its lineage", async () => {
    const check = engineContract.find((c) => c.name.startsWith("sees the end of a lineage"));
    await expect(check?.run(subjectOf(new SilentEndEngine()))).rejects.toThrow("ended without an error");
  });

  it("catches a capture started again that gives the segment it started in no longer than where it started", async () => {
    const check = engineContract.find((c) => c.name.startsWith("sees the end of a lineage"));
    await expect(check?.run(subjectOf(new ShortResumeEngine({ endsLineageWith: "failure" })))).rejects.toThrow(
      "ending at or before where it started",
    );
  });

  it("catches a capture started again that loses the rest of an ended lineage", async () => {
    const check = engineContract.find((c) => c.name.startsWith("sees the end of a lineage"));
    await expect(check?.run(subjectOf(new ForgetfulEngine({ endsLineageWith: "failure" })))).rejects.toThrow(
      "in no segment of that lineage",
    );
  });

  it("catches a capture of the new lineage that gives a segment of the ended one", async () => {
    const check = engineContract.find((c) => c.name.startsWith("sees the end of a lineage"));
    await expect(check?.run(subjectOf(new LingeringEngine()))).rejects.toThrow("segment of the ended one");
  });

  it("catches a capture that lets a segment go before the next one is asked for", async () => {
    const check = engineContract.find((c) => c.name.startsWith("keeps a segment readable"));
    await expect(check?.run(subjectOf(new HastyEngine()))).rejects.toThrow("no longer readable");
  });

  it("accepts the current segment given again, longer, then complete", async () => {
    const check = engineContract.find((c) => c.name.startsWith("captures the log"));
    await expect(check?.run(subjectOf(new RegivingEngine()))).resolves.toBeUndefined();
  });

  it("catches a capture that leaves a gap between segments", async () => {
    const check = engineContract.find((c) => c.name.startsWith("captures the log"));
    await expect(check?.run(subjectOf(new GappyEngine()))).rejects.toThrow("leave a gap");
  });

  it("catches a gap that a check of continuity accepting anything would let through", async () => {
    const engine = new GappyEngine();
    engine.continues = () => true;
    const check = engineContract.find((c) => c.name.startsWith("captures the log"));
    await expect(check?.run(subjectOf(engine))).rejects.toThrow("finds no gap");
  });

  it("catches a restored copy that keeps a setting that runs a command, or a start-up copied as it is", async () => {
    const contract = engineContract.find((c) => c.name.startsWith("starts a restored copy"));
    // The check throws as it runs, before any promise: run it inside one.
    const check = { run: (subject: EngineContractSubject) => Promise.resolve().then(() => contract?.run(subject)) };
    const keeping = new FakeEngine();
    Object.assign(keeping, { restoredStartup: (original: RenderedSettings) => original });
    await expect(check.run(subjectOf(keeping))).rejects.toThrow("keeps a setting that runs a command");
    // An engine that starts a copy on an image whose entry point it does not know.
    const anyImage = new FakeEngine();
    const reading = anyImage.restoredStartup.bind(anyImage);
    Object.assign(anyImage, {
      restoredStartup: (original: RenderedSettings, copy: CopyContext) =>
        reading(original, { ...copy, image: "fake-database:1" }),
    });
    await expect(check.run(subjectOf(anyImage))).rejects.toThrow("not refused");
    const copying = new FakeEngine();
    const neutralize = copying.restoredStartup.bind(copying);
    Object.assign(copying, {
      restoredStartup: (original: RenderedSettings, copy: CopyContext) =>
        original.channel === "arguments" && original.arguments.includes("run-my-own-database")
          ? original
          : neutralize(original, copy),
    });
    await expect(check.run(subjectOf(copying))).rejects.toThrow("not refused");
    const quoting = new FakeEngine();
    const honest = quoting.restoredStartup.bind(quoting);
    Object.assign(quoting, {
      restoredStartup: (original: RenderedSettings, copy: CopyContext) => {
        try {
          return honest(original, copy);
        } catch {
          throw new UnreadableStartupError(`Cannot read ${JSON.stringify(original)}.`);
        }
      },
    });
    const quotingSubject = subjectOf(quoting);
    await expect(check.run(quotingSubject)).rejects.toThrow("quotes an item");
    await expect(
      check.run({ ...quotingSubject, startup: { ...quotingSubject.startup, withCommand: [] } }),
    ).rejects.toThrow("needs samples");
  });

  it("catches an engine that refuses an image it does not know as a start-up, or a start-up as an image", async () => {
    const contract = engineContract.find((c) => c.name.startsWith("starts a restored copy"));
    const check = { run: (subject: EngineContractSubject) => Promise.resolve().then(() => contract?.run(subject)) };
    /** An engine that refuses as its `refuse` does whatever the fake engine refuses. */
    const refusing = (refuse: () => Error): FakeEngine => {
      const engine = new FakeEngine();
      const honest = engine.restoredStartup.bind(engine);
      Object.assign(engine, {
        restoredStartup: (original: RenderedSettings, copy: CopyContext) => {
          try {
            return honest(original, copy);
          } catch {
            throw refuse();
          }
        },
      });
      return engine;
    };
    await expect(check.run(subjectOf(refusing(() => new UnreadableStartupError())))).rejects.toThrow(
      "not refused with an UnreadableImageError",
    );
    await expect(check.run(subjectOf(refusing(() => new UnreadableImageError())))).rejects.toThrow(
      "is refused as an image",
    );
  });

  it("catches a check of the settings that counts a setting at its default as in effect", async () => {
    const engine = new FakeEngine();
    const run = engine.runTask.bind(engine);
    engine.runTask = (task) => (task.variables.some((v) => v.value === "keep=0") ? 0 : run(task));
    const check = engineContract.find((c) => c.name.startsWith("runs its activation tasks"));
    await expect(check?.run(subjectOf(engine))).rejects.toThrow("at its default");
  });

  it("catches an engine that tells apart the versions of one family, or groups them all", async () => {
    const contract = engineContract.find((c) => c.name.startsWith("supports its version"));
    // The check throws as it runs, before any promise: run it inside one.
    const check = { run: (subject: EngineContractSubject) => Promise.resolve().then(() => contract?.run(subject)) };
    const exact = new FakeEngine({ versions: VERSIONS });
    Object.assign(exact, { versionFamily: (version: string) => version });
    await expect(check.run(subjectOf(exact))).rejects.toThrow("told apart");
    const single = new FakeEngine({ versions: VERSIONS });
    Object.assign(single, { versionFamily: () => "all" });
    await expect(check.run(subjectOf(single))).rejects.toThrow("different families are one");
  });

  it("catches an engine that does not tell the log held, or fails a capture past a loss with another error", async () => {
    const check = engineContract.find((c) => c.name.startsWith("tells the log it holds"));
    const silent = new FakeEngine();
    Object.assign(silent, { retainedLog: () => Promise.resolve(undefined) });
    await expect(check?.run(subjectOf(silent))).rejects.toThrow("does not tell how much log");
    class Vague extends FakeEngine {
      override capture(access: DatabaseAccess, from?: LogPosition): LogCapture {
        const inner = super.capture(access, from);
        async function* segments(): AsyncGenerator<Segment> {
          try {
            yield* inner.segments;
          } catch (error) {
            throw error instanceof LogLostError ? new Error("The capture failed.") : error;
          }
        }
        return { segments: segments(), stop: () => inner.stop() };
      }
    }
    await expect(check?.run(subjectOf(new Vague()))).rejects.toThrow("did not fail with a LogLostError");
  });

  it("catches a check of the settings that always succeeds", async () => {
    const engine = new FakeEngine();
    engine.runTask = () => 0;
    const check = engineContract.find((c) => c.name.startsWith("runs its activation tasks"));
    await expect(check?.run(subjectOf(engine))).rejects.toThrow("not in effect is found");
  });
});

/** The next segment of a capture, which must come. */
async function nextSegment(iterator: AsyncIterator<Segment>): Promise<Segment> {
  const next = await iterator.next();
  if (next.done === true) throw new Error("The capture ended.");
  return next.value;
}

describe("FakeEngine", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 19, 10, minute));

  it("starts a restored copy as the original, without the settings that run a command, in the same channel", () => {
    const engine = new FakeEngine();
    const copy = { image: "fake-database:1", dataPath: "/data" };
    expect(
      engine.restoredStartup(
        { channel: "configuration-file", lines: ["log = on", "on-restore = fetch", "x = 1"] },
        copy,
      ),
    ).toEqual({ channel: "configuration-file", lines: ["log = on", "x = 1"] });
    const environment = [{ name: "TZ", value: Secret.of("UTC") }];
    expect(engine.restoredStartup({ channel: "arguments", arguments: ["--log=on"], environment }, copy)).toEqual({
      channel: "arguments",
      arguments: ["--log=on"],
      environment,
    });
    expect(() => engine.restoredStartup({ channel: "arguments", arguments: ["--log=on", "-x"] }, copy)).toThrow(
      UnreadableStartupError,
    );
    expect(() =>
      engine.restoredStartup({ channel: "arguments", command: ["my-database"], arguments: ["--log=on"] }, copy),
    ).toThrow(UnreadableStartupError);
    expect(() =>
      engine.restoredStartup({ channel: "arguments", arguments: ["--log=on"] }, { ...copy, image: "other:1" }),
    ).toThrow(UnreadableImageError);
    // The image first: another start-up would not lift its refusal.
    expect(() =>
      engine.restoredStartup({ channel: "arguments", arguments: ["--log=on", "-x"] }, { ...copy, image: "other:1" }),
    ).toThrow(UnreadableImageError);
    const refused = (): unknown => {
      try {
        return engine.restoredStartup({ channel: "arguments", arguments: ["--log=on", "-x"] }, copy);
      } catch (error) {
        return error;
      }
    };
    expect(refused()).toBeInstanceOf(UnreadableStartupError);
    expect(refused()).not.toBeInstanceOf(UnreadableImageError);
  });

  it("gives the changes written before a loss, unread, before it fails with a LogLostError", async () => {
    const engine = new FakeEngine({ changesPerSegment: 4 });
    const database = engine.addDatabase("db");
    database.write(at(1));
    const capture = engine.capture(agent);
    const iterator = capture.segments[Symbol.asyncIterator]();
    expect((await nextSegment(iterator)).end).toBe("db-1/000000000001");
    // Written, then dropped before the capture read them: what it received before the loss is given first.
    for (const minute of [2, 3, 4, 5, 6]) database.write(at(minute));
    database.dropHeldLog();
    const given: string[] = [];
    let failure: unknown;
    try {
      for (;;) {
        const next = await iterator.next();
        if (next.done === true) break;
        given.push(next.value.end);
      }
    } catch (error) {
      failure = error;
    } finally {
      await capture.stop();
    }
    expect(failure).toBeInstanceOf(LogLostError);
    expect(given).toEqual(["db-1/000000000004", "db-1/000000000006"]);
    // Cleared, a capture without a position starts from what the database holds now.
    await engine.clearLostLog(agent);
    database.lostLog = false;
    await engine.clearLostLog(agent);
    database.write(at(7));
    const fresh = engine.capture(agent);
    const after = fresh.segments[Symbol.asyncIterator]();
    expect((await nextSegment(after)).end).toBe("db-1/000000000007");
    await fresh.stop();
  });

  it("starts again from the current position once cleared, lost log or not, as a slot created again does", async () => {
    const engine = new FakeEngine({ changesPerSegment: 4 });
    const database = engine.addDatabase("db");
    for (const minute of [1, 2, 3, 4, 5, 6]) database.write(at(minute));
    // No loss: the slot is created again all the same, and holds nothing written before.
    await engine.clearLostLog(agent);
    database.write(at(7));
    const fresh = engine.capture(agent);
    const iterator = fresh.segments[Symbol.asyncIterator]();
    expect(await nextSegment(iterator)).toMatchObject({ name: "segment-000000000001", end: "db-1/000000000007" });
    await fresh.stop();
    // A capture from an earlier position of the lineage starts where the database holds log again.
    const resumed = engine.capture(agent, logPosition("db-1/000000000002"));
    const again = await nextSegment(resumed.segments[Symbol.asyncIterator]());
    expect(again).toMatchObject({ name: "segment-000000000001", end: "db-1/000000000007" });
    await resumed.stop();
  });

  it("gives the current segment again as it grows, misses no change written meanwhile, and waits until stopped", async () => {
    const engine = new FakeEngine({ changesPerSegment: 4 });
    const database = engine.addDatabase("db");
    database.write(at(1));
    const capture = engine.capture(agent);
    const iterator = capture.segments[Symbol.asyncIterator]();
    const first = await nextSegment(iterator);
    expect(first).toMatchObject({ name: "segment-000000000000", complete: false, end: "db-1/000000000001" });
    for (const minute of [2, 3, 4, 5]) database.write(at(minute));
    const grown = await nextSegment(iterator);
    expect(grown).toMatchObject({ name: "segment-000000000000", complete: true, start: first.start });
    expect(grown.end).toBe("db-1/000000000004");
    const next = await nextSegment(iterator);
    expect(next).toMatchObject({ name: "segment-000000000001", complete: false, start: "db-1/000000000004" });
    expect(next.changes).toEqual({ start: at(5), end: at(5) });
    const waiting = iterator.next();
    await capture.stop();
    expect((await waiting).done).toBe(true);
  });

  it("leaves out the start of the first segment's change times when told, as after a restart of the agent", async () => {
    const engine = new FakeEngine({ changesPerSegment: 2, provesFirstChangeStart: false });
    const database = engine.addDatabase("db");
    for (const minute of [1, 2, 3]) database.write(at(minute));
    const capture = engine.capture(agent);
    const iterator = capture.segments[Symbol.asyncIterator]();
    expect((await nextSegment(iterator)).changes).toEqual({ end: at(2) });
    expect((await nextSegment(iterator)).changes).toEqual({ start: at(3), end: at(3) });
    await capture.stop();
  });

  it("resumes a capture from the segment that holds a position", async () => {
    const engine = new FakeEngine({ changesPerSegment: 2 });
    const database = engine.addDatabase("db");
    for (const minute of [1, 2, 3, 4, 5]) database.write(at(minute));
    const capture = engine.capture(agent, logPosition("db-1/000000000003"));
    const iterator = capture.segments[Symbol.asyncIterator]();
    expect((await nextSegment(iterator)).name).toBe("segment-000000000001");
    await capture.stop();
  });

  it("fails a running capture at once when told, and gives the rest of the ended lineage to a capture started again", async () => {
    const engine = new FakeEngine({ changesPerSegment: 4, endsLineageWith: "failure" });
    const database = engine.addDatabase("db", "first");
    database.write(at(1));
    const capture = engine.capture(agent);
    const iterator = capture.segments[Symbol.asyncIterator]();
    const before = await nextSegment(iterator);
    database.write(at(2));
    database.write(at(3));
    database.branch("second");
    await expect(iterator.next()).rejects.toThrow("lost the database");
    const again = engine.capture(agent, before.end);
    const resumed = again.segments[Symbol.asyncIterator]();
    expect(await nextSegment(resumed)).toMatchObject({
      lineage: "first",
      start: before.start,
      end: "first/000000000003",
    });
    await expect(resumed.next()).rejects.toThrow(LineageEndedError);
    const fresh = engine.capture(agent);
    database.write(at(4));
    expect((await nextSegment(fresh.segments[Symbol.asyncIterator]())).lineage).toBe("second");
    await fresh.stop();
  });

  it("gives the segment a capture starts in again only longer, with or without change times", async () => {
    for (const withoutTimes of [false, true]) {
      const engine = new FakeEngine({ changesPerSegment: 4, resumesWithoutChangeTimes: withoutTimes });
      const database = engine.addDatabase("db");
      for (const minute of [1, 2, 3]) database.write(at(minute));
      const capture = engine.capture(agent, logPosition("db-1/000000000003"));
      const iterator = capture.segments[Symbol.asyncIterator]();
      const waiting = iterator.next();
      database.write(at(4));
      const again = (await waiting).value as Segment;
      expect(again).toMatchObject({ name: "segment-000000000000", start: "db-1/000000000000" });
      expect(again.end).toBe("db-1/000000000004");
      expect(again.changes).toEqual(withoutTimes ? undefined : { start: at(1), end: at(4) });
      database.write(at(5));
      expect((await nextSegment(iterator)).changes).toEqual({ start: at(5), end: at(5) });
      await capture.stop();
    }
  });

  it("lets a segment go once the next one is asked for", async () => {
    const engine = new FakeEngine({ changesPerSegment: 4 });
    const database = engine.addDatabase("db");
    database.write(at(1));
    const capture = engine.capture(agent);
    const iterator = capture.segments[Symbol.asyncIterator]();
    const first = await nextSegment(iterator);
    database.write(at(2));
    await nextSegment(iterator);
    await expect(new Response(first.content).arrayBuffer()).rejects.toThrow("segment is gone");
    await capture.stop();
  });

  it("orders positions within a lineage only, and fails a capture when the lineage ends", async () => {
    const engine = new FakeEngine();
    const database = engine.addDatabase("db", "first");
    database.write(at(1));
    const capture = engine.capture(agent);
    const iterator = capture.segments[Symbol.asyncIterator]();
    const before = await nextSegment(iterator);
    database.branch("second");
    const ended = await iterator.next().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(ended).toBeInstanceOf(LineageEndedError);
    expect((ended as LineageEndedError).lineage).toBe("first");
    database.write(at(2));
    const backup = engine.backup(agent, "full");
    for await (const _ of backup.content) {
      // Read to the end, which settles the bounds.
    }
    const bounds = await backup.bounds;
    expect(bounds.lineage).toBe("second");
    expect(() => engine.compare(before.end, bounds.end)).toThrow();
    expect(engine.continues(before.end, bounds.start)).toBe(false);
  });

  it("starts an incremental backup at its own checkpoint, from the basis of the previous one", async () => {
    const engine = new FakeEngine();
    const database = engine.addDatabase("db");
    database.write(at(1));
    const full = engine.backup(agent, "full");
    for await (const _ of full.content) {
      // Read to the end.
    }
    const previous = await full.bounds;
    database.write(at(2));
    database.write(at(3));
    const incremental = engine.backup(agent, "incremental", previous);
    for await (const _ of incremental.content) {
      // Read to the end.
    }
    const bounds = await incremental.bounds;
    expect(previous.end).toBe("db-1/000000000001");
    expect(bounds.start).toBe("db-1/000000000003");
    expect(() => engine.backup(agent, "incremental", withoutBasis(previous))).toThrow();
    const logical = new FakeEngine({ capabilities: { incrementalBackups: false } });
    logical.addDatabase("db");
    expect(() => logical.backup(agent, "incremental", previous)).toThrow();
  });

  it("checks the settings in effect, and creates the replication account again without change", () => {
    const engine = new FakeEngine();
    const database = engine.addDatabase("db");
    const activation = engine.activation({ version: "1", main, replication });
    expect(engine.runTask(engine.checkSettings(main, activation.settings))).toBe(1);
    database.settingsInEffect = activation.settings;
    expect(engine.runTask(engine.checkSettings(main, activation.settings))).toBe(0);
    for (const task of activation.tasks) expect(engine.runTask(task)).toBe(0);
    for (const task of activation.tasks) expect(engine.runTask(task)).toBe(0);
    expect([...database.accounts]).toEqual(["agent"]);
    database.up = false;
    expect(engine.runTask(engine.waitUntilReady(main))).not.toBe(0);
  });

  it("reads back the settings it rendered, for either channel", () => {
    const engine = new FakeEngine();
    const settings = [{ name: "log", value: "on" }];
    expect(engine.parseRendered(engine.renderSettings(settings, "arguments"))).toEqual(settings);
    expect(engine.parseRendered(engine.renderSettings(settings, "configuration-file"))).toEqual(settings);
  });

  it("tells whether the database answers, and stops holding log once released", async () => {
    const engine = new FakeEngine();
    const database = engine.addDatabase("db");
    database.up = false;
    expect(await engine.ready(agent)).toBe(false);
    await engine.release(agent);
    expect(database.holdsLog).toBe(false);
  });

  it("announces a restart and a change of nature as the capabilities say, with no password shown", () => {
    const request = { version: "1", main, replication };
    expect(new FakeEngine().activation(request).notices).toEqual(["restart"]);
    const changing = new FakeEngine({ capabilities: { activationRestarts: false, activationChangesNature: true } });
    expect(changing.activation(request).notices).toEqual(["connection-strings"]);
    const shown = JSON.stringify(changing.activation(request));
    expect(shown).not.toContain("main password");
    expect(shown).not.toContain("replication password");
  });
});

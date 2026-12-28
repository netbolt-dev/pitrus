import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { LineageEndedError, LogLostError, Secret, type Segment } from "@pitrus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChangeBounds, type Probe, segmentPiece, spoolFolder, startCapture } from "./capture.js";
import { postgresLineage, postgresPosition } from "./positions.js";
import type { RunningTool, ToolRunner } from "./tools.js";

const ACCESS = { host: "db.internal", port: 5432, account: "pitrus", password: Secret.of("replication password") };
const SYSTEM = "7449133265405423652";
const OPTIONS = {
  slot: "pitrus",
  pollIntervalMs: 10,
  partialIntervalMs: 10,
  probeIntervalMs: 10,
  refreshIntervalMs: 10,
  commitMarginMs: 1000,
};
/** 2026-12-19T10:00:00Z on the server's clock, in microseconds. */
const SERVER_TIME = 1_798_365_600_000_000n;

function finished(stdout: string, code = 0, stderr = ""): RunningTool {
  return {
    stdout: new Response(stdout).body ?? new ReadableStream(),
    exit: Promise.resolve({ code, stderr }),
    interrupt: () => undefined,
  };
}

/** The segment an iteration gave. */
function yielded(result: IteratorResult<Segment>): Segment {
  if (result.done === true) throw new Error("The capture ended.");
  return result.value;
}

/** A server whose clock and log position stay where they are. */
const still = (): Probe => ({ time: SERVER_TIME, lsn: 0x3800000n });

/**
 * Tools that answer as a database on timeline 1 would, with a pg_receivewal that writes the given files into its
 * spool folder, then runs until it is interrupted.
 */
interface FakeOptions {
  /** When pg_receivewal stops by itself, with an error, as on a lost connection. */
  readonly receiverExitMs?: number;
  /** When each reading session ends by itself, as when the server closes it. */
  readonly sessionMs?: number;
  /** Counts the reading sessions opened. */
  readonly opened?: () => void;
  /** Counts the receivers started. */
  readonly received?: () => void;
  /** Each receiver started receives 100 bytes more of the current segment than the one before. */
  readonly grow?: boolean;
  /** How long the server takes to answer IDENTIFY_SYSTEM, after the first time. */
  readonly identifyMs?: number;
  /** The server never answers the first IDENTIFY_SYSTEM, until the tool is interrupted. */
  readonly firstIdentifyHangs?: boolean;
  /** Each reading session gives one reading, then nothing, without ending: a server or a network that hangs. */
  readonly hang?: boolean;
  /** What the database says of the agent's slot: its `wal_status` and the bytes it holds. Default: reserved, 0. */
  readonly slot?: string;
}

function fakeTools(
  files: Record<string, Uint8Array>,
  timeline: number | (() => number | undefined) = 1,
  probe: () => Probe | string = still,
  options: FakeOptions = {},
): ToolRunner {
  let identified = 0;
  let receivers = 0;
  return (tool, args, environment) => {
    if (tool === "psql" && args.includes("replication=true")) {
      // A function of the moment gives the server's timeline, or nothing once the server no longer answers.
      const now = typeof timeline === "number" ? timeline : timeline();
      if (now === undefined) return finished("", 2, "psql: error: connection to server failed: Connection refused");
      const answer = `${SYSTEM}|${String(now)}|0/5000060|\n16MB\n170004\n`;
      if (identified === 0 && options.firstIdentifyHangs === true) {
        identified++;
        let interrupt: () => void = () => undefined;
        const interrupted = new Promise<{ code: number; stderr: string }>((resolve) => {
          interrupt = () => {
            resolve({ code: 130, stderr: "psql: interrupted" });
          };
        });
        return {
          stdout: new ReadableStream<Uint8Array>({
            async start(controller) {
              await interrupted;
              controller.close();
            },
          }),
          exit: interrupted,
          interrupt,
        };
      }
      if (identified++ === 0 || options.identifyMs === undefined) return finished(answer);
      const wait = new Promise((resolve) => setTimeout(resolve, options.identifyMs));
      return {
        stdout: new ReadableStream<Uint8Array>({
          async start(controller) {
            await wait;
            controller.enqueue(new TextEncoder().encode(answer));
            controller.close();
          },
        }),
        exit: wait.then(() => ({ code: 0, stderr: "" })),
        interrupt: () => undefined,
      };
    }
    if (tool === "psql" && args.some((arg) => arg.includes("pg_replication_slots"))) {
      return finished(`${options.slot ?? "reserved|0"}\n`);
    }
    if (tool === "psql") {
      // The reading session: a reading at once, then one every 10 ms until it is interrupted.
      options.opened?.();
      const first = probe();
      if (typeof first === "string") return finished("", 2, first.replace("{password}", environment.PGPASSWORD ?? ""));
      const text = (reading: Probe): string => {
        const lsn = `${(reading.lsn >> 32n).toString(16)}/${(reading.lsn & 0xffffffffn).toString(16)}`;
        return `${String(reading.time)}\n${lsn.toUpperCase()}\n`;
      };
      let stop: () => void = () => undefined;
      const exit = new Promise<{ code: number; stderr: string }>((resolve) => {
        stop = () => {
          resolve({ code: 0, stderr: "" });
        };
      });
      const encoder = new TextEncoder();
      const stdout = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(text(first)));
          if (options.hang === true) {
            void exit.then(() => {
              controller.close();
            });
            return;
          }
          const timer = setInterval(() => {
            const reading = probe();
            if (typeof reading !== "string") controller.enqueue(encoder.encode(text(reading)));
          }, 10);
          void exit.then(() => {
            clearInterval(timer);
            controller.close();
          });
        },
      });
      if (options.sessionMs !== undefined) setTimeout(stop, options.sessionMs);
      return { stdout, exit, interrupt: stop };
    }
    if (tool === "pg_receivewal" && args.includes("--create-slot")) return finished("");
    options.received?.();
    const folder = args[args.indexOf("-D") + 1] ?? "";
    let stop: () => void = () => undefined;
    let exitWith: (exit: { code: number; stderr: string }) => void = () => undefined;
    const exit = new Promise<{ code: number; stderr: string }>((resolve) => {
      exitWith = resolve;
      stop = () => {
        resolve({ code: 0, stderr: "" });
      };
    });
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(folder, name), bytes);
    if (options.grow === true) {
      writeFileSync(join(folder, "000000010000000000000004.gz.partial"), gzipSync(Buffer.alloc(700 + 100 * receivers)));
    }
    receivers++;
    if (options.receiverExitMs !== undefined) {
      setTimeout(() => {
        stop = () => undefined;
        // A tool that echoed the password it was given: no error of the capture carries it.
        exitWith({ code: 1, stderr: `pg_receivewal: error: disconnected (${environment.PGPASSWORD ?? ""})` });
      }, options.receiverExitMs);
    }
    return {
      stdout: new ReadableStream(),
      exit,
      interrupt: () => {
        stop();
      },
    };
  };
}

let spool: string | undefined;
afterEach(async () => {
  if (spool !== undefined) await rm(spool, { recursive: true, force: true });
});

describe("a piece of the current segment (docs/adr/0060)", () => {
  const lineage = postgresLineage(SYSTEM, 1);
  const start = postgresPosition(lineage, 0x3000000n);
  const at = (offset: number) => postgresPosition(lineage, 0x3000000n + BigInt(offset));
  const raw = Buffer.from(Array.from({ length: 3 * 8192 }, (_, index) => (index * 31) % 251));

  it("holds the bytes after the cut, as a gzip member that follows the earlier version's", async () => {
    const earlier = gzipSync(raw.subarray(0, 8192), { level: 1 });
    const later = gzipSync(raw, { level: 1 });
    const piece = await segmentPiece(later, start, at(8192));
    expect(gunzipSync(piece)).toEqual(raw.subarray(8192));
    expect(gunzipSync(Buffer.concat([earlier, piece]))).toEqual(raw);
    // At the version's end, a member that holds nothing: joined, the version alone.
    const empty = await segmentPiece(later, start, at(raw.length));
    expect(gunzipSync(empty)).toHaveLength(0);
    expect(gunzipSync(Buffer.concat([later, empty]))).toEqual(raw);
  });

  it("refuses a cut before the segment's start, past the version's end, or in another lineage", async () => {
    const content = gzipSync(raw, { level: 1 });
    await expect(segmentPiece(content, start, postgresPosition(lineage, 0x2fffffen))).rejects.toThrow(/inside/u);
    await expect(segmentPiece(content, start, at(raw.length + 1))).rejects.toThrow(/inside/u);
    const other = postgresPosition(postgresLineage(SYSTEM, 2), 0x3000010n);
    await expect(segmentPiece(content, start, other)).rejects.toThrow(/inside/u);
  });
});

describe("the capture", () => {
  it("reads its segments once, since a second reading would start a second receiver on the slot", () => {
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      tools: () => {
        throw new Error("No tool runs before the segments are read.");
      },
      spoolPath: "/spool",
    });
    capture.segments[Symbol.asyncIterator]();
    expect(() => capture.segments[Symbol.asyncIterator]()).toThrow(/once/u);
  });

  it("keeps one spool folder per database", () => {
    expect(spoolFolder("/spool", ACCESS)).toBe("/spool/db.internal-5432");
    expect(spoolFolder("/spool", { ...ACCESS, port: 5433 })).not.toBe(spoolFolder("/spool", ACCESS));
  });

  it("gives what the old timeline holds, then fails with the end of its lineage when the database changes timeline", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      spoolPath: spool,
      tools: fakeTools({
        "000000010000000000000003.gz": gzipSync(Buffer.alloc(1024)),
        "000000010000000000000004.gz.partial": gzipSync(Buffer.alloc(512)),
        "00000002.history.gz": gzipSync(Buffer.from("1\t0/4000200\tno recovery target specified\n")),
        "000000020000000000000004.gz.partial": gzipSync(Buffer.alloc(256)),
      }),
    });
    const given: Segment[] = [];
    let failure: unknown;
    try {
      for await (const segment of capture.segments) given.push(segment);
    } catch (error) {
      failure = error;
    }
    await capture.stop();
    expect(given.map((segment) => [segment.name, segment.complete])).toEqual([
      ["000000010000000000000003", true],
      ["000000010000000000000004", false],
    ]);
    expect(failure).toBeInstanceOf(LineageEndedError);
    expect((failure as LineageEndedError).lineage).toBe(postgresLineage(SYSTEM, 1));
  });

  it("leaves out the old timeline its slot still streams after a switch, and gives the new one from its start", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      spoolPath: spool,
      tools: fakeTools(
        {
          "000000010000000000000003.gz": gzipSync(Buffer.alloc(1024)),
          "000000010000000000000004.gz.partial": gzipSync(Buffer.alloc(512)),
          "00000002.history.gz": gzipSync(Buffer.from("1\t0/4000200\tno recovery target specified\n")),
          "000000020000000000000004.gz": gzipSync(Buffer.alloc(1024)),
        },
        2,
      ),
    });
    const iterator = capture.segments[Symbol.asyncIterator]();
    const first = yielded(await iterator.next());
    await capture.stop();
    // A capture gives its own lineage only: no reading of it proves a time of the old one, which a capture started
    // from a position of that lineage gives.
    expect([first.name, first.lineage, first.complete]).toEqual([
      "000000020000000000000004",
      postgresLineage(SYSTEM, 2),
      true,
    ]);
    const left = await readdir(spoolFolder(spool, ACCESS));
    expect(left.filter((name) => name.startsWith("00000001"))).toEqual([]);
  });

  it("times each segment's changes by the server's clock, less the margin, where its end reaches a reading", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      spoolPath: spool,
      tools: fakeTools({
        "000000010000000000000003.gz": gzipSync(Buffer.alloc(1024)),
        "000000010000000000000004.gz.partial": gzipSync(Buffer.alloc(512)),
      }),
    });
    const iterator = capture.segments[Symbol.asyncIterator]();
    const complete = await iterator.next();
    const partial = await iterator.next();
    await capture.stop();
    const time = new Date(Number(SERVER_TIME / 1000n) - 1000);
    // The reading lies inside segment 3: nothing proves when the changes before it were made, so it has no start.
    expect(complete.value).toMatchObject({ complete: true });
    expect(yielded(complete).changes).toEqual({ end: time });
    expect(partial.value).toMatchObject({ complete: false, changes: { start: time, end: time } });
  });

  it("proves no start for the first segment after a restart, whose earlier readings are lost", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    const files = { "000000010000000000000004.gz.partial": gzipSync(Buffer.alloc(512)) };
    // Before the restart, a reading lies before the segment's start: it has a start.
    const before = startCapture(ACCESS, undefined, { ...OPTIONS, spoolPath: spool, tools: fakeTools(files) });
    const first = yielded(await before.segments[Symbol.asyncIterator]().next());
    await before.stop();
    expect(first.changes?.start).toBeInstanceOf(Date);
    // The capture restarts from where it was: its readings now lie inside the segment, past its start.
    const after = startCapture(ACCESS, first.start, {
      ...OPTIONS,
      spoolPath: spool,
      tools: fakeTools(files, 1, () => ({ time: SERVER_TIME + 60_000_000n, lsn: 0x4000100n })),
    });
    const again = yielded(await after.segments[Symbol.asyncIterator]().next());
    await after.stop();
    expect(again.name).toBe("000000010000000000000004");
    expect(again.changes).toEqual({ end: new Date(Number(SERVER_TIME / 1000n) + 60_000 - 1000) });
  });

  it("gives the current segment again for a later time when the database writes nothing", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    let readings = 0n;
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      spoolPath: spool,
      tools: fakeTools({ "000000010000000000000004.gz.partial": gzipSync(Buffer.alloc(512)) }, 1, () => ({
        time: SERVER_TIME + 1_000_000n * readings++,
        lsn: 0x4000100n,
      })),
    });
    const given: Segment[] = [];
    for await (const segment of capture.segments) {
      given.push(segment);
      if (given.length === 3) break;
    }
    await capture.stop();
    expect(new Set(given.map((segment) => segment.end)).size).toBe(1);
    const ends = given.map((segment) => segment.changes?.end.getTime() ?? 0);
    expect(ends[0]).toBeGreaterThan(0);
    expect(ends[1]).toBeGreaterThan(ends[0] ?? 0);
    expect(ends[2]).toBeGreaterThan(ends[1] ?? 0);
  });

  it("goes on giving the current segment as it grows when the clock steps back", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    const name = "000000010000000000000004.gz.partial";
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      spoolPath: spool,
      tools: fakeTools({ [name]: gzipSync(Buffer.alloc(512)) }),
    });
    const iterator = capture.segments[Symbol.asyncIterator]();
    const first = yielded(await iterator.next());
    const clock = vi
      .spyOn(Date, "now")
      .mockImplementation(() => performance.timeOrigin + performance.now() - 3_600_000);
    try {
      writeFileSync(join(spoolFolder(spool, ACCESS), name), gzipSync(Buffer.alloc(1024)));
      const waited = new Promise<undefined>((resolve) => {
        setTimeout(() => {
          resolve(undefined);
        }, 4000);
      });
      const grown = await Promise.race([iterator.next(), waited]);
      if (grown === undefined) throw new Error("The current segment was not given again.");
      expect(yielded(grown)).toMatchObject({ name: first.name, start: first.start, complete: false });
      expect(yielded(grown).end).not.toBe(first.end);
    } finally {
      clock.mockRestore();
      await capture.stop();
    }
  });

  it("gives no time of changes past what it received, however the clock moves", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    let readings = 0n;
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      spoolPath: spool,
      tools: fakeTools(
        {
          "000000010000000000000003.gz": gzipSync(Buffer.alloc(1024)),
          "000000010000000000000004.gz.partial": gzipSync(Buffer.alloc(512)),
        },
        1,
        () => ({ time: SERVER_TIME + 1_000_000n * readings++, lsn: 0x4000300n }),
      ),
    });
    const given: Segment[] = [];
    const reading = (async () => {
      for await (const segment of capture.segments) given.push(segment);
    })();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await capture.stop();
    await reading;
    expect(readings).toBeGreaterThan(5n);
    expect(given.map((segment) => [segment.name, segment.changes])).toEqual([
      ["000000010000000000000003", undefined],
      ["000000010000000000000004", undefined],
    ]);
  });

  it("says that the database postgres is missing, rather than read the clock elsewhere", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      spoolPath: spool,
      tools: fakeTools(
        {},
        1,
        () => 'psql: error: connection to server failed: FATAL:  database "postgres" does not exist',
      ),
    });
    const iterator = capture.segments[Symbol.asyncIterator]();
    await expect(iterator.next()).rejects.toThrow(/database postgres, which does not exist/u);
  });

  it("fails with psql's error when its reading session cannot open, the password masked", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      spoolPath: spool,
      tools: fakeTools({}, 1, () => "psql: error: password {password} refused"),
    });
    const failure = await capture.segments[Symbol.asyncIterator]()
      .next()
      .catch((error: unknown) => error);
    await capture.stop();
    expect(String(failure)).toContain("psql exited with code 2: psql: error: password ******** refused");
    expect(String(failure)).not.toContain(ACCESS.password.reveal());
  });

  it("keeps, for each position, the latest time a reading at or before it gives", () => {
    const bounds = new ChangeBounds(0);
    bounds.add({ time: 10_000n, lsn: 100n });
    bounds.add({ time: 30_000n, lsn: 300n });
    // A clock set back: this reading gives less for later positions, but still more for positions from 200 on.
    bounds.add({ time: 20_000n, lsn: 200n });
    bounds.add({ time: 5000n, lsn: 400n });
    expect([50n, 100n, 250n, 300n, 500n].map((lsn) => bounds.at(lsn))).toEqual([undefined, 10, 20, 30, 30]);
    expect(bounds.range(250n, 350n)).toEqual({ start: new Date(20), end: new Date(30) });
  });

  it("gives the current segment as far as it arrived when pg_receivewal stops, then fails if the server is gone", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    let asked = 0;
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      // Long enough that only the end of the capture gives the current segment.
      partialIntervalMs: 60_000,
      refreshIntervalMs: 60_000,
      restartWindowMs: 50,
      spoolPath: spool,
      tools: fakeTools(
        { "000000010000000000000004.gz.partial": gzipSync(Buffer.alloc(700)) },
        () => (asked++ === 0 ? 1 : undefined),
        still,
        { receiverExitMs: 100 },
      ),
    });
    const given: Segment[] = [];
    let failure: unknown;
    try {
      for await (const segment of capture.segments) given.push(segment);
    } catch (error) {
      failure = error;
    }
    await capture.stop();
    expect(given.map((segment) => [segment.name, segment.end])).toEqual([
      ["000000010000000000000004", postgresPosition(postgresLineage(SYSTEM, 1), 0x4000000n + 700n)],
    ]);
    expect(String(failure)).toContain("pg_receivewal exited with code 1");
    expect(String(failure)).toContain("(********)");
    expect(String(failure)).not.toContain(ACCESS.password.reveal());
  });

  it("gives what its spool holds, then fails with lost log, when the database dropped what the slot held", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    const inner = fakeTools({}, 1, still, { slot: "lost|" });
    // A pg_receivewal whose last files reach the spool as it stops, when the database dropped what the slot held: only
    // the round of the loop that sees it stopped can give them, so the loss is told only once they are given.
    const tools: ToolRunner = (tool, args, environment) => {
      const running = inner(tool, args, environment);
      if (tool !== "pg_receivewal" || args.includes("--create-slot")) return running;
      const folder = args[args.indexOf("-D") + 1] ?? "";
      const exit = new Promise<{ code: number; stderr: string }>((resolve) => {
        setTimeout(() => {
          writeFileSync(join(folder, "000000010000000000000003.gz"), gzipSync(Buffer.alloc(16 * 1024 * 1024)));
          writeFileSync(join(folder, "000000010000000000000004.gz.partial"), gzipSync(Buffer.alloc(700)));
          resolve({ code: 1, stderr: "pg_receivewal: error: unexpected termination of replication stream" });
        }, 200);
      });
      return { ...running, exit };
    };
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      // Long enough that no round of the loop reads the spool but the one that sees pg_receivewal stopped.
      pollIntervalMs: 60_000,
      partialIntervalMs: 60_000,
      refreshIntervalMs: 60_000,
      spoolPath: spool,
      tools,
    });
    const given: Segment[] = [];
    let failure: unknown;
    try {
      for await (const segment of capture.segments) {
        await segment.content.cancel();
        given.push(segment);
      }
    } catch (error) {
      failure = error;
    }
    await capture.stop();
    expect(given.map((segment) => [segment.name, segment.complete])).toEqual([
      ["000000010000000000000003", true],
      ["000000010000000000000004", false],
    ]);
    expect(failure).toBeInstanceOf(LogLostError);
  });

  it("stops at once while it reads the slot of a database that does not answer", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    const inner = fakeTools({}, 1, still, { receiverExitMs: 20 });
    const slot = { read: false };
    const tools: ToolRunner = (tool, args, environment) => {
      if (tool !== "psql" || !args.some((arg) => arg.includes("pg_replication_slots"))) {
        return inner(tool, args, environment);
      }
      // A database that accepts the connection and never answers: psql waits until it is interrupted.
      slot.read = true;
      let interrupt: () => void = () => undefined;
      const exit = new Promise<{ code: number; stderr: string }>((resolve) => {
        interrupt = () => {
          resolve({ code: 143, stderr: "terminated" });
        };
      });
      const stdout = new ReadableStream<Uint8Array>({
        start(controller) {
          void exit.then(() => {
            controller.close();
          });
        },
      });
      return { stdout, exit, interrupt };
    };
    const capture = startCapture(ACCESS, undefined, { ...OPTIONS, spoolPath: spool, tools });
    const iterator = capture.segments[Symbol.asyncIterator]();
    const ended = iterator.next();
    const since = Date.now();
    while (!slot.read) {
      if (Date.now() - since > 5000) throw new Error("The capture never read the slot.");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const stopping = Date.now();
    await capture.stop();
    expect((await ended).done).toBe(true);
    expect(Date.now() - stopping).toBeLessThan(2000);
  });

  it("stops at once while it asks a server that does not answer who it is, after pg_receivewal stopped", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    const inner = fakeTools({}, 1, still, { receiverExitMs: 20 });
    const asked = { count: 0 };
    const tools: ToolRunner = (tool, args, environment) => {
      if (tool !== "psql" || !args.includes("replication=true") || asked.count++ === 0) {
        return inner(tool, args, environment);
      }
      // A server that accepts the connection and never answers IDENTIFY_SYSTEM: psql waits until it is interrupted.
      let interrupt: () => void = () => undefined;
      const exit = new Promise<{ code: number; stderr: string }>((resolve) => {
        interrupt = () => {
          resolve({ code: 143, stderr: "terminated" });
        };
      });
      const stdout = new ReadableStream<Uint8Array>({
        start(controller) {
          void exit.then(() => {
            controller.close();
          });
        },
      });
      return { stdout, exit, interrupt };
    };
    const capture = startCapture(ACCESS, undefined, { ...OPTIONS, restartWindowMs: 60_000, spoolPath: spool, tools });
    const iterator = capture.segments[Symbol.asyncIterator]();
    const ended = iterator.next();
    const since = Date.now();
    while (asked.count < 2) {
      if (Date.now() - since > 5000) throw new Error("The capture never asked the server again.");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const stopping = Date.now();
    await capture.stop();
    expect((await ended).done).toBe(true);
    expect(Date.now() - stopping).toBeLessThan(2000);
  });

  it("starts pg_receivewal again when the server answers on the same lineage, and goes on while it receives", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    let receivers = 0;
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      restartWindowMs: 50,
      spoolPath: spool,
      tools: fakeTools({}, 1, still, {
        receiverExitMs: 50,
        grow: true,
        received: () => {
          receivers++;
        },
      }),
    });
    let failure: unknown;
    const reading = (async () => {
      for await (const segment of capture.segments) await segment.content.cancel();
    })().catch((error: unknown) => {
      failure = error;
    });
    // The third start comes past the restart window, since each pg_receivewal runs as long as the window: the capture
    // goes on because it receives. Waited for, however slow the machine; a capture that gives up ends the wait.
    while (receivers < 3 && failure === undefined) await new Promise((resolve) => setTimeout(resolve, 5));
    await capture.stop();
    await reading;
    expect(failure).toBeUndefined();
    expect(receivers).toBeGreaterThanOrEqual(3);
  });

  it("fails when pg_receivewal stops again and again without receiving anything", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    let receivers = 0;
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      restartWindowMs: 50,
      spoolPath: spool,
      tools: fakeTools({ "000000010000000000000004.gz.partial": gzipSync(Buffer.alloc(700)) }, 1, still, {
        receiverExitMs: 20,
        received: () => {
          receivers++;
        },
      }),
    });
    let failure: unknown;
    const reading = (async () => {
      for await (const segment of capture.segments) await segment.content.cancel();
    })().catch((error: unknown) => {
      failure = error;
    });
    // A slot dropped, a segment already removed: the server answers, pg_receivewal stops at once, each time.
    await Promise.race([reading, new Promise((resolve) => setTimeout(resolve, 4000))]);
    await capture.stop();
    await reading;
    expect(String(failure)).toContain("pg_receivewal exited with code 1");
    expect(String(failure)).toContain("(********)");
    expect(String(failure)).not.toContain(ACCESS.password.reveal());
    expect(receivers).toBeGreaterThanOrEqual(2);
  });

  it("starts no pg_receivewal once stopped while it asks the server who it is", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    let receivers = 0;
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      spoolPath: spool,
      tools: fakeTools({ "000000010000000000000004.gz.partial": gzipSync(Buffer.alloc(700)) }, 1, still, {
        receiverExitMs: 50,
        identifyMs: 300,
        received: () => {
          receivers++;
        },
      }),
    });
    const reading = (async () => {
      for await (const segment of capture.segments) await segment.content.cancel();
    })().catch(() => undefined);
    // pg_receivewal stops at 50 ms; the server answers who it is at 350 ms; the capture stops in between.
    await new Promise((resolve) => setTimeout(resolve, 150));
    await capture.stop();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await reading;
    expect(receivers).toBe(1);
  });

  it("stops at once while the server has not answered who it is yet, giving nothing", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    let receivers = 0;
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      spoolPath: spool,
      tools: fakeTools({}, 1, still, {
        firstIdentifyHangs: true,
        received: () => {
          receivers++;
        },
      }),
    });
    const given: Segment[] = [];
    const reading = (async () => {
      for await (const segment of capture.segments) given.push(segment);
    })();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const asked = Date.now();
    await capture.stop();
    await reading;
    expect(Date.now() - asked).toBeLessThan(2000);
    expect(given).toEqual([]);
    expect(receivers).toBe(0);
  });

  it("gives what it received, then ends with its lineage, when the server comes back on another timeline", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    let asked = 0;
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      partialIntervalMs: 60_000,
      refreshIntervalMs: 60_000,
      spoolPath: spool,
      tools: fakeTools(
        { "000000010000000000000004.gz.partial": gzipSync(Buffer.alloc(700)) },
        () => (asked++ === 0 ? 1 : 2),
        still,
        { receiverExitMs: 100 },
      ),
    });
    const given: Segment[] = [];
    let failure: unknown;
    try {
      for await (const segment of capture.segments) given.push(segment);
    } catch (error) {
      failure = error;
    }
    await capture.stop();
    expect(given.map((segment) => [segment.name, segment.end])).toEqual([
      ["000000010000000000000004", postgresPosition(postgresLineage(SYSTEM, 1), 0x4000000n + 700n)],
    ]);
    expect(failure).toBeInstanceOf(LineageEndedError);
    expect((failure as LineageEndedError).lineage).toBe(postgresLineage(SYSTEM, 1));
  });

  it("gives no version of the current segment that ends at or before where it starts from", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    // pg_receivewal, started again, receives the current segment from its start: its first bytes end before the
    // position the capture starts from, which an earlier capture already gave.
    const from = postgresPosition(postgresLineage(SYSTEM, 1), 0x4000000n + 500n);
    const capture = startCapture(ACCESS, from, {
      ...OPTIONS,
      spoolPath: spool,
      tools: fakeTools({ "000000010000000000000004.gz.partial": gzipSync(Buffer.alloc(300)) }, 1, () => ({
        time: SERVER_TIME,
        lsn: 0x4000600n,
      })),
    });
    const given: Segment[] = [];
    const reading = (async () => {
      for await (const segment of capture.segments) given.push(segment);
    })();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(given).toEqual([]);
    // Then it receives past the position: that version is given.
    writeFileSync(join(spoolFolder(spool, ACCESS), "000000010000000000000004.gz.partial"), gzipSync(Buffer.alloc(800)));
    await new Promise((resolve) => setTimeout(resolve, 200));
    await capture.stop();
    await reading;
    expect(given.map((segment) => segment.end)).toEqual([
      postgresPosition(postgresLineage(SYSTEM, 1), 0x4000000n + 800n),
    ]);
  });

  it("ends a reading session that gives nothing, and opens another, while the log is still received", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    let opened = 0;
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      spoolPath: spool,
      tools: fakeTools({ "000000010000000000000004.gz.partial": gzipSync(Buffer.alloc(512)) }, 1, still, {
        hang: true,
        opened: () => {
          opened++;
        },
      }),
    });
    let failure: unknown;
    const reading = (async () => {
      for await (const segment of capture.segments) await segment.content.cancel();
    })().catch((error: unknown) => {
      failure = error;
    });
    // Three intervals and the statement timeout of five seconds without a reading, then a pause of a second.
    await new Promise((resolve) => setTimeout(resolve, 7000));
    await capture.stop();
    await reading;
    expect(failure).toBeUndefined();
    expect(opened).toBeGreaterThanOrEqual(2);
  }, 15_000);

  it("gives what the spool holds of a lineage that ended before saying it ended, and keeps the new one's files", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    const folder = spoolFolder(spool, ACCESS);
    await mkdir(folder, { recursive: true });
    // A capture of timeline 1 stopped with its receiver, which had already received the start of timeline 2.
    writeFileSync(join(folder, "lineage"), `${postgresLineage(SYSTEM, 1)}\n`);
    writeFileSync(join(folder, "000000010000000000000004.gz.partial"), gzipSync(Buffer.alloc(900)));
    writeFileSync(join(folder, "00000002.history.gz"), gzipSync(Buffer.from("1\t0/4000384\tno recovery target\n")));
    writeFileSync(join(folder, "000000020000000000000004.gz"), gzipSync(Buffer.alloc(1024)));
    const from = postgresPosition(postgresLineage(SYSTEM, 1), 0x4000000n + 500n);
    const ending = startCapture(ACCESS, from, { ...OPTIONS, spoolPath: spool, tools: fakeTools({}, 2) });
    const given: Segment[] = [];
    let failure: unknown;
    try {
      for await (const segment of ending.segments) given.push(segment);
    } catch (error) {
      failure = error;
    }
    expect(given.map((segment) => [segment.name, segment.end])).toEqual([
      ["000000010000000000000004", postgresPosition(postgresLineage(SYSTEM, 1), 0x4000000n + 900n)],
    ]);
    expect(failure).toBeInstanceOf(LineageEndedError);
    // The next capture follows timeline 2 from the segment its receiver had already written; the old timeline's
    // files leave the spool.
    const following = startCapture(ACCESS, undefined, { ...OPTIONS, spoolPath: spool, tools: fakeTools({}, 2) });
    const iterator = following.segments[Symbol.asyncIterator]();
    const next = yielded(await iterator.next());
    await following.stop();
    expect(next).toMatchObject({
      name: "000000020000000000000004",
      lineage: postgresLineage(SYSTEM, 2),
      complete: true,
    });
  });

  it("opens its reading session again when it ends", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    let opened = 0;
    const capture = startCapture(ACCESS, undefined, {
      ...OPTIONS,
      spoolPath: spool,
      tools: fakeTools({ "000000010000000000000004.gz.partial": gzipSync(Buffer.alloc(512)) }, 1, still, {
        sessionMs: 30,
        opened: () => {
          opened++;
        },
      }),
    });
    const reading = (async () => {
      for await (const segment of capture.segments) await segment.content.cancel();
    })();
    await new Promise((resolve) => setTimeout(resolve, 1300));
    await capture.stop();
    await reading;
    // The first session, then another after a pause of a second.
    expect(opened).toBe(2);
  });

  it("fails with the end of its lineage when asked to continue a lineage the database left", async () => {
    spool = await mkdtemp(join(tmpdir(), "pitrus-capture-"));
    const capture = startCapture(ACCESS, postgresPosition(postgresLineage(SYSTEM, 2), 0x3000000n), {
      ...OPTIONS,
      spoolPath: spool,
      tools: fakeTools({}),
    });
    const iterator = capture.segments[Symbol.asyncIterator]();
    await expect(iterator.next()).rejects.toBeInstanceOf(LineageEndedError);
  });
});

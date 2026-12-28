// The capture of a database's log by `pg_receivewal` 19 on the agent's replication slot (docs/adr/0013-postgresql-
// engine.md). pg_receivewal writes into a spool folder of the agent's volume: each segment compressed with gzip and
// flushed as it arrives (`--synchronous`), as `<segment>.gz.partial` while it is written, renamed `<segment>.gz` once
// complete. The capture watches that folder and gives each complete segment once, and the current one again each time
// it has grown, decompressing what has arrived so far to know where it ends.
//
// The time of changes (`changes`): every few seconds the capture reads the server's clock, then the position up to
// which the server has reserved its log, in that order. Every change made before the clock's time, less a margin,
// lies below that position; a segment whose end reaches it holds every such change, from its lineage's start.
//
// How long the capture waits for anything is measured on `performance.now()`, which never steps back, as the system's
// clock may: the current segment would otherwise not be given again until that clock caught up.

import { createReadStream } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { constants, gunzip, gzip } from "node:zlib";

import {
  type DatabaseAccess,
  type Lineage,
  LineageEndedError,
  type LogCapture,
  LogLostError,
  type LogPosition,
  type Segment,
  type ChangeTimes,
  changeTimes,
  timeRange,
} from "@pitrus/core";

import { identify, libpqEnvironment, type SystemIdentity } from "./connection.js";
import {
  lineageOf,
  parseLineage,
  parseLsn,
  parsePosition,
  parseWalFileName,
  postgresLineage,
  postgresPosition,
  type PostgresPosition,
} from "./positions.js";
import { readSlot } from "./slot.js";
import { runToText, ToolError, type RunningTool, type ToolExit, type ToolRunner } from "./tools.js";

const gunzipAsync = promisify(gunzip);
const gzipAsync = promisify(gzip);

const COMPLETE = /^([0-9A-F]{24})\.gz$/u;
const PARTIAL = /^([0-9A-F]{24})\.gz\.partial$/u;
// pg_receivewal compresses timeline history files too: `0000000N.history.gz`, or `.partial` while it writes one.
const HISTORY = /^([0-9A-F]{8})\.history(?:\.gz)?(?:\.partial)?$/u;
const LINEAGE_FILE = "lineage";

/** What a capture needs from the engine. */
export interface CaptureOptions {
  readonly tools: ToolRunner;
  /** The folder of the agent's volume where each database has its spool folder. */
  readonly spoolPath: string;
  readonly slot: string;
  /** How often the spool folder is read. */
  readonly pollIntervalMs: number;
  /** How often, at most, the current segment is given again as it grows. */
  readonly partialIntervalMs: number;
  /** How often the capture reads the server's clock and log position. */
  readonly probeIntervalMs: number;
  /**
   * How often, at most, the current segment is given again when only the end of its changes moved, as on a quiet
   * database: its bytes are sent again for a later time only.
   */
  readonly refreshIntervalMs: number;
  /**
   * What is taken off the server's clock: the longest a committing transaction may take between reading the time it
   * records and reserving its place in the log (docs/adr/0013-postgresql-engine.md).
   */
  readonly commitMarginMs: number;
  /**
   * How long, when pg_receivewal stops, the capture tries to reach the server again: the same lineage starts
   * pg_receivewal again, another one ends the capture with the end of its lineage. Also how long pg_receivewal may
   * stop again and again without receiving anything before the capture fails. Default: a minute.
   */
  readonly restartWindowMs?: number;
}

/**
 * The default margin taken off the server's clock: a commit reads its time, then reserves its place in the log, a few
 * microseconds later, or as long as it waits for a lock on the insertion of the log, which a backend may hold while it
 * waits for a disk (docs/adr/0013-postgresql-engine.md).
 */
export const DEFAULT_COMMIT_MARGIN_MS = 10_000;

/** What the capture reads of the server, in this order: its clock, in microseconds since 1970, then its position. */
// EXTRACT is grammar, which names pg_catalog's function itself.
export const PROBE_TIME_SQL = "SELECT (extract(epoch FROM pg_catalog.clock_timestamp()) * 1000000)::pg_catalog.int8";
export const PROBE_POSITION_SQL = "SELECT pg_catalog.pg_current_wal_insert_lsn()";

/** A reading of the server: its clock, then the position up to which it had reserved its log. */
export interface Probe {
  /** Microseconds since 1970, on the server's clock. */
  readonly time: bigint;
  readonly lsn: bigint;
}

/** The file of the reading session's script, in the spool folder. */
const PROBE_FILE = "probe.sql";
const MISSING_POSTGRES = 'database "postgres" does not exist';
/** The statement timeout of the reading session, in milliseconds. */
const STATEMENT_TIMEOUT_MS = 5000;

/**
 * The script of the reading session: one query of two statements, the clock then the position, which psql's `\watch`
 * sends again at each interval. One query, so that each reading runs both in this order.
 */
export function probeScript(intervalMs: number): string {
  return `${PROBE_TIME_SQL} \\; ${PROBE_POSITION_SQL} \\watch ${String(intervalMs / 1000)}\n`;
}

/** Calls `line` for each line of a stream of text, as it arrives. */
async function eachLine(stream: ReadableStream<Uint8Array>, line: (text: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, { stream: true });
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    for (const text of lines) line(text);
  }
  if (rest.length > 0) line(rest);
}

/**
 * The readings of the server: one session of the replication role to the database `postgres`, kept open, in which
 * psql reads the clock then the position at each interval, with no transaction open between two readings, a short
 * statement timeout, no idle timeout of the server's, TCP keepalives, and an application name that says it is Pitrus.
 * The session is a walsender in database mode (`replication=database`): a smart shutdown does not wait for it, and
 * it opens at `max_connections`, in a place of `max_wal_senders`. A session that gives no reading for three intervals
 * and a statement timeout is interrupted. A session that ends is opened again after a pause that doubles from a
 * second up to a minute, back to a second after a session that lasted a minute. Only the first session decides of
 * the capture: it fails when the database `postgres` does not exist, or when that session ends without a reading.
 * After it, readings that fail only hold the time of changes back; the log is still received.
 */
class ProbeSession {
  readonly ready: Promise<void>;
  #stopped = false;
  #tool: RunningTool | undefined;
  readonly #pause = new AbortController();
  #settle: { resolve: () => void; reject: (error: Error) => void } | undefined;
  readonly #done: Promise<void>;

  constructor(
    private readonly tools: ToolRunner,
    private readonly access: DatabaseAccess,
    private readonly script: string,
    private readonly bounds: ChangeBounds,
    private readonly intervalMs: number,
  ) {
    this.ready = new Promise((resolve, reject) => {
      this.#settle = { resolve, reject };
    });
    this.#done = this.#loop();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#pause.abort();
    this.#tool?.interrupt();
    await this.#done;
  }

  // A method, so that type narrowing does not assume the session cannot have been stopped meanwhile.
  #isStopped(): boolean {
    return this.#stopped;
  }

  #fail(error: Error): void {
    const settle = this.#settle;
    this.#settle = undefined;
    settle?.reject(error);
  }

  async #loop(): Promise<void> {
    let pause = 0;
    while (!this.#isStopped()) {
      const opened = performance.now();
      const tool = this.tools(
        "psql",
        [
          "-X",
          "-q",
          "-At",
          "-v",
          "ON_ERROR_STOP=1",
          "-d",
          "dbname=postgres replication=database keepalives_idle=20 keepalives_interval=5 keepalives_count=3 " +
            "tcp_user_timeout=30000",
          "-f",
          this.script,
        ],
        {
          ...libpqEnvironment(this.access),
          PGAPPNAME: "pitrus-capture",
          PGOPTIONS:
            `-c search_path=pg_catalog,pg_temp -c statement_timeout=${String(STATEMENT_TIMEOUT_MS)} ` +
            "-c lock_timeout=5000 -c idle_in_transaction_session_timeout=5000 -c idle_session_timeout=0 " +
            "-c default_transaction_read_only=on",
        },
      );
      this.#tool = tool;
      let time: bigint | undefined;
      // The watchdog: a session alive that gives nothing, as on a server or a network that hangs, is ended.
      let lastReading = performance.now();
      const watchdog = setInterval(
        () => {
          if (performance.now() - lastReading > 3 * this.intervalMs + STATEMENT_TIMEOUT_MS) tool.interrupt();
        },
        Math.max(this.intervalMs, 10),
      );
      await eachLine(tool.stdout, (line) => {
        if (/^\d+$/u.test(line)) {
          time = BigInt(line);
        } else if (/^[0-9A-F]+\/[0-9A-F]+$/u.test(line) && time !== undefined) {
          this.bounds.add({ time, lsn: parseLsn(line) });
          time = undefined;
          lastReading = performance.now();
          const settle = this.#settle;
          this.#settle = undefined;
          settle?.resolve();
        }
      }).catch(() => undefined);
      const exit = await tool.exit;
      clearInterval(watchdog);
      if (this.#isStopped()) return;
      if (this.#settle !== undefined) {
        this.#fail(
          exit.stderr.includes(MISSING_POSTGRES)
            ? new Error(
                "The capture reads the time of the database's server through its database postgres, which does " +
                  "not exist: create it again (CREATE DATABASE postgres) for the capture to run.",
              )
            : new ToolError("psql", exit.code, exit.stderr, libpqEnvironment(this.access)),
        );
        return;
      }
      pause = performance.now() - opened >= 60_000 || pause === 0 ? 1000 : Math.min(pause * 2, 60_000);
      await delay(pause, undefined, { signal: this.#pause.signal }).catch(() => undefined);
    }
  }
}

/**
 * What the probes say of positions: for a position, a time such that every change made before it lies below the
 * position. Each probe gives its time less the margin for every position at or after its own; a probe that another
 * one reads earlier in the log and later on the clock says nothing more, and is dropped.
 */
export class ChangeBounds {
  #probes: { readonly lsn: bigint; readonly ms: number }[] = [];

  constructor(private readonly marginMs: number) {}

  add(probe: Probe): void {
    const ms = Number(probe.time / 1000n) - this.marginMs;
    if (this.#probes.some((kept) => kept.lsn <= probe.lsn && kept.ms >= ms)) return;
    this.#probes = this.#probes.filter((kept) => !(kept.lsn >= probe.lsn && kept.ms <= ms));
    this.#probes.push({ lsn: probe.lsn, ms });
  }

  /** The time before which every change lies below a position, if a probe tells it, in milliseconds since 1970. */
  at(lsn: bigint): number | undefined {
    let best: number | undefined;
    for (const probe of this.#probes) {
      if (probe.lsn <= lsn && (best === undefined || probe.ms > best)) best = probe.ms;
    }
    return best;
  }

  /**
   * The times of a segment's changes: what lies before its end, and what lies before its start, left out when no
   * reading lies before it, as in the segment a capture starts in.
   */
  range(start: bigint, end: bigint): ChangeTimes | undefined {
    const last = this.at(end);
    if (last === undefined) return undefined;
    const first = this.at(start);
    return changeTimes(new Date(last), first === undefined ? undefined : new Date(first));
  }
}

/** The spool folder of a database, named after its host and port. */
export function spoolFolder(spoolPath: string, access: DatabaseAccess): string {
  return join(spoolPath, `${access.host}-${String(access.port)}`.replaceAll(/[^A-Za-z0-9._-]/gu, "_"));
}

function bytesStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/**
 * The piece of a version of the current segment after `from` (docs/adr/0060): the bytes of the segment after the
 * offset of `from`, compressed as a gzip member of their own, at the level of the versions. Members end to end are one
 * gzip stream (RFC 1952), which the reconstruction's `gzip -dc` reads whole, GNU gzip and BusyBox alike.
 */
export async function segmentPiece(content: Uint8Array, start: LogPosition, from: LogPosition): Promise<Uint8Array> {
  const first = parsePosition(start);
  const cut = parsePosition(from);
  if (first.systemIdentifier !== cut.systemIdentifier || first.timeline !== cut.timeline || cut.lsn < first.lsn) {
    throw new Error("A piece starts inside the segment, at or after its start.");
  }
  const bytes = await gunzipAsync(content);
  const offset = cut.lsn - first.lsn;
  if (offset > BigInt(bytes.length)) {
    throw new Error("A piece starts inside the segment, at or before the end of the version.");
  }
  return new Uint8Array(await gzipAsync(bytes.subarray(Number(offset)), { level: 1 }));
}

/**
 * Reads what has arrived of a segment being written: its gzip stream is cut anywhere, so it is inflated up to where
 * it stops, as far as a flush of pg_receivewal made it readable.
 */
async function receivedBytes(path: string): Promise<Buffer | undefined> {
  let compressed: Buffer;
  try {
    compressed = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return await gunzipAsync(compressed, { finishFlush: constants.Z_SYNC_FLUSH });
  } catch {
    // A file just created, whose gzip header is not written yet.
    return undefined;
  }
}

/**
 * A file of the spool as a segment of its own timeline's lineage, with no time of changes: a segment of a lineage
 * that ended, given so that nothing of it is lost. Left out when it is of another timeline than asked, when it ends
 * at or before a position already given, or when nothing of it arrived.
 */
async function spooledSegment(
  folder: string,
  name: string,
  systemIdentifier: string,
  segmentSize: number,
  timeline?: number,
  after = -1n,
): Promise<Segment | undefined> {
  const complete = COMPLETE.exec(name)?.[1];
  const wal = complete ?? PARTIAL.exec(name)?.[1];
  if (wal === undefined) return undefined;
  const parsed = parseWalFileName(wal, segmentSize);
  if (timeline !== undefined && parsed.timeline !== timeline) return undefined;
  const lineage = postgresLineage(systemIdentifier, parsed.timeline);
  const path = join(folder, name);
  const info = await stat(path).catch(() => undefined);
  if (info === undefined) return undefined;
  const received = timeRange(new Date(info.mtimeMs), new Date(info.mtimeMs));
  const start = postgresPosition(lineage, parsed.start);
  if (complete !== undefined) {
    const end = parsed.start + BigInt(segmentSize);
    if (end <= after) return undefined;
    return {
      name: wal,
      lineage,
      start,
      end: postgresPosition(lineage, end),
      received,
      complete: true,
      content: bytesStream(await readFile(path)),
    };
  }
  const bytes = await receivedBytes(path);
  if (bytes === undefined || parsed.start + BigInt(bytes.length) <= after) return undefined;
  return {
    name: wal,
    lineage,
    start,
    end: postgresPosition(lineage, parsed.start + BigInt(bytes.length)),
    received,
    complete: false,
    content: bytesStream(await gzipAsync(bytes, { level: 1 })),
  };
}

/** A running capture: pg_receivewal, and the reading of its spool folder. */
class SpoolCapture implements LogCapture {
  readonly segments: AsyncIterable<Segment>;
  /** Aborts what the capture waits on (the server's identity, the reading of the slot) when it stops. */
  readonly #stopping = new AbortController();
  #stopped = false;
  #receiver: RunningTool | undefined;
  #exit: ToolExit | undefined;
  #wake: (() => void) | undefined;
  #iterated = false;
  #probes: ProbeSession | undefined;

  constructor(
    private readonly access: DatabaseAccess,
    private readonly from: LogPosition | undefined,
    private readonly options: CaptureOptions,
  ) {
    // One pg_receivewal per capture: a second iteration would start a second one on the same slot and spool.
    this.segments = {
      [Symbol.asyncIterator]: () => {
        if (this.#iterated) throw new Error("The segments of a capture are read once.");
        this.#iterated = true;
        return this.#run();
      },
    };
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#stopping.abort();
    this.#wake?.();
    await this.#probes?.stop();
    const receiver = this.#receiver;
    if (receiver !== undefined) {
      receiver.interrupt();
      await receiver.exit;
    }
  }

  // A method, not the field, so that type narrowing does not assume the capture cannot have been stopped meanwhile.
  #isStopped(): boolean {
    return this.#stopped;
  }

  #sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      function done(): void {
        clearTimeout(timer);
        resolve();
      }
      this.#wake = done;
    });
  }

  async *#run(): AsyncGenerator<Segment> {
    const { tools, slot } = this.options;
    const environment = libpqEnvironment(this.access);
    let identity: SystemIdentity;
    try {
      identity = await identify(tools, this.access, { signal: this.#stopping.signal });
    } catch (error) {
      // Stopped while the server was asked: nothing to give.
      if (this.#isStopped()) return;
      throw error;
    }
    const lineage = postgresLineage(identity.systemIdentifier, identity.timeline);
    const size = BigInt(identity.segmentSize);
    const folder = spoolFolder(this.options.spoolPath, this.access);
    let next: bigint | undefined;
    // What was given before the capture started: no version of a segment that ends at or before it is given again.
    let given = -1n;
    if (this.from !== undefined) {
      const from = parsePosition(this.from);
      given = from.lsn;
      if (lineageOf(from) !== lineage) {
        // What the spool still holds of the lineage that ended is given first, so that nothing of it is lost.
        yield* this.#leftovers(folder, from, identity.segmentSize);
        throw new LineageEndedError(
          lineageOf(from),
          "The log left its lineage: the database follows another lineage than the capture's start.",
        );
      }
      next = from.lsn / size;
    }
    await this.#prepare(folder, lineage, identity.segmentSize, next);
    // The readings start before the log is received; the first one also tells at once that the database postgres is
    // missing.
    const bounds = new ChangeBounds(this.options.commitMarginMs);
    const script = join(folder, PROBE_FILE);
    await writeFile(script, probeScript(this.options.probeIntervalMs));
    const probes = new ProbeSession(tools, this.access, script, bounds, this.options.probeIntervalMs);
    this.#probes = probes;
    try {
      await probes.ready;
      await runToText(tools, "pg_receivewal", ["--create-slot", "--if-not-exists", "-S", slot, "-w"], environment);
    } catch (error) {
      await probes.stop();
      throw error;
    }
    if (this.#isStopped()) {
      await probes.stop();
      return;
    }

    const receive = (): RunningTool => {
      const started = tools(
        "pg_receivewal",
        ["-D", folder, "-S", slot, "--synchronous", "--compress=gzip", "--no-loop", "-w"],
        environment,
      );
      this.#receiver = started;
      this.#exit = undefined;
      void started.exit.then((exit) => {
        if (this.#receiver !== started) return;
        this.#exit = exit;
        this.#wake?.();
      });
      return started;
    };
    let receiver = receive();
    // How far the spool reached, and since when the restarts of pg_receivewal receive nothing more.
    let reached = -1n;
    let reachedAtRestart = -1n;
    let stalledSince: number | undefined;
    let restartPause = 1000;
    let received = 0;
    const firstSeen = new Map<string, number>();
    let partialName: string | undefined;
    let partialLength = 0;
    let partialChanges: number | undefined;
    let partialAt = -Infinity;
    const times = (name: string, modified: number): ReturnType<typeof timeRange> => {
      const end = Math.max(modified, received);
      received = end;
      const start = Math.min(firstSeen.get(name) ?? end, end);
      firstSeen.set(name, start);
      return timeRange(new Date(start), new Date(end));
    };

    try {
      for (;;) {
        const exited = this.#exit;
        const names = (await readdir(folder)).sort();
        // The timeline of each file: a later one than the capture's means the database left the lineage while
        // captured. What it wrote before on the capture's timeline is given first, the current segment as far as it
        // arrived. An earlier one comes from a slot left behind a timeline switch: pg_receivewal streams the old
        // timeline up to the switch first. It belongs to the lineage that ended, and leaves the spool without being
        // given: a capture gives its own lineage only, and no reading of this one proves a time of it. A capture
        // started from a position of that lineage gives it (leftovers), then ends.
        const timelineOf = (name: string): number | undefined => {
          const history = HISTORY.exec(name)?.[1];
          if (history !== undefined) return Number.parseInt(history, 16);
          const wal = (COMPLETE.exec(name) ?? PARTIAL.exec(name))?.[1];
          return wal === undefined ? undefined : parseWalFileName(wal, identity.segmentSize).timeline;
        };
        // pg_receivewal may still write the old timeline's current segment: it leaves it once a segment of the
        // current timeline exists.
        const moved = names.some((name) => {
          const wal = (COMPLETE.exec(name) ?? PARTIAL.exec(name))?.[1];
          return wal !== undefined && parseWalFileName(wal, identity.segmentSize).timeline === identity.timeline;
        });
        for (const name of names) {
          const timeline = timelineOf(name);
          if (timeline === undefined || timeline >= identity.timeline) continue;
          if (PARTIAL.test(name) && !moved) continue;
          await rm(join(folder, name), { force: true });
        }
        const other = names.find((name) => (timelineOf(name) ?? 0) > identity.timeline);
        const ended = other !== undefined;
        for (const name of names) {
          const match = COMPLETE.exec(name);
          if (match?.[1] === undefined) continue;
          const wal = parseWalFileName(match[1], identity.segmentSize);
          if (wal.timeline !== identity.timeline) continue;
          const number = wal.start / size;
          if (next !== undefined && number < next) continue;
          const path = join(folder, name);
          const info = await stat(path);
          const changes = bounds.range(wal.start, wal.start + size);
          if (wal.start + size > reached) reached = wal.start + size;
          yield {
            name: match[1],
            lineage,
            start: postgresPosition(lineage, wal.start),
            end: postgresPosition(lineage, wal.start + size),
            received: times(match[1], info.mtimeMs),
            ...(changes === undefined ? {} : { changes }),
            complete: true,
            content: Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>,
          };
          // The consumer asked for the next segment: it is done with this one, which leaves the spool.
          await rm(path, { force: true });
          firstSeen.delete(match[1]);
          next = number + 1n;
          if (partialName === match[1]) {
            partialName = undefined;
            partialLength = 0;
            partialChanges = undefined;
          }
        }
        const partial = names
          .map((name) => PARTIAL.exec(name)?.[1])
          .find(
            (name) => name !== undefined && parseWalFileName(name, identity.segmentSize).timeline === identity.timeline,
          );
        // Before the capture ends, on a change of lineage or when pg_receivewal stops, the current segment is given
        // as far as it arrived.
        const final = ended || exited !== undefined;
        const sincePartial = performance.now() - partialAt;
        if (partial !== undefined && (final || sincePartial >= this.options.partialIntervalMs)) {
          const wal = parseWalFileName(partial, identity.segmentSize);
          const number = wal.start / size;
          const path = join(folder, `${partial}.gz.partial`);
          const info = await stat(path).catch(() => undefined);
          const bytes = info === undefined ? undefined : await receivedBytes(path);
          if (bytes !== undefined && wal.start + BigInt(bytes.length) > reached) {
            reached = wal.start + BigInt(bytes.length);
          }
          const reaches = bytes !== undefined && wal.start + BigInt(bytes.length) > given;
          if ((next === undefined || number >= next) && bytes !== undefined && info !== undefined && reaches) {
            if (partialName !== partial) {
              partialName = partial;
              partialLength = 0;
              partialChanges = undefined;
            }
            const end = wal.start + BigInt(bytes.length);
            const changes = bounds.range(wal.start, end);
            const grew = bytes.length > partialLength;
            // On a quiet database, the same bytes now hold every change up to a later time: given again, less often.
            const later =
              bytes.length >= partialLength &&
              changes !== undefined &&
              changes.end.getTime() > (partialChanges ?? -Infinity) &&
              (final || sincePartial >= this.options.refreshIntervalMs);
            if (grew || later) {
              partialLength = bytes.length;
              partialChanges = changes?.end.getTime();
              partialAt = performance.now();
              yield {
                name: partial,
                lineage,
                start: postgresPosition(lineage, wal.start),
                end: postgresPosition(lineage, end),
                received: times(partial, info.mtimeMs),
                ...(changes === undefined ? {} : { changes }),
                complete: false,
                content: bytesStream(await gzipAsync(bytes, { level: 1 })),
              };
            }
          }
        }
        if (ended) {
          throw new LineageEndedError(lineage, `The log left its lineage: the database changed timeline (${other}).`);
        }
        if (this.#isStopped()) return;
        if (exited !== undefined) {
          // pg_receivewal lost the server: what it received was given above. The server is asked again who it is.
          const now = await this.#reach(exited);
          if (now === undefined || this.#isStopped()) return;
          if (now !== lineage) {
            throw new LineageEndedError(lineage, `The log left its lineage: the database now follows ${now}.`);
          }
          // The database dropped log the slot held, past max_slot_wal_keep_size: what the spool held was given above,
          // and nothing more will come. A reading that fails says nothing: pg_receivewal starts again.
          const slotNow = await readSlot(tools, this.access, slot, { signal: this.#stopping.signal }).catch(
            () => undefined,
          );
          if (this.#isStopped()) return;
          if (slotNow?.status === "lost") {
            throw new LogLostError(
              "The database dropped log it held for the agent's slot, past max_slot_wal_keep_size: the log has a gap.",
            );
          }
          // A pg_receivewal that stops again and again without receiving anything (a slot dropped, a segment
          // already removed, a slot another process holds) fails the capture once the restart window has passed.
          if (reached > reachedAtRestart) {
            reachedAtRestart = reached;
            stalledSince = undefined;
            restartPause = 1000;
          } else {
            stalledSince ??= performance.now();
            if (performance.now() - stalledSince >= (this.options.restartWindowMs ?? 60_000)) {
              throw new ToolError("pg_receivewal", exited.code, exited.stderr, environment);
            }
            await this.#sleep(restartPause);
            restartPause = Math.min(restartPause * 2, 10_000);
            if (this.#isStopped()) return;
          }
          receiver = receive();
          continue;
        }
        await this.#sleep(this.options.pollIntervalMs);
      }
    } finally {
      receiver.interrupt();
      await Promise.all([receiver.exit, probes.stop()]);
    }
  }

  /**
   * After pg_receivewal stopped, asks the server who it is (IDENTIFY_SYSTEM) until it answers, for at most the restart
   * window, with pauses from a second up to ten: its lineage, or undefined once the capture is stopped. A server that
   * does not answer in time fails the capture with pg_receivewal's error.
   */
  async #reach(exited: ToolExit): Promise<Lineage | undefined> {
    const deadline = performance.now() + (this.options.restartWindowMs ?? 60_000);
    let pause = 1000;
    for (;;) {
      if (this.#isStopped()) return undefined;
      try {
        const identity = await identify(this.options.tools, this.access, { signal: this.#stopping.signal });
        if (this.#isStopped()) return undefined;
        return postgresLineage(identity.systemIdentifier, identity.timeline);
      } catch {
        if (this.#isStopped()) return undefined;
        if (performance.now() + pause > deadline) {
          throw new ToolError("pg_receivewal", exited.code, exited.stderr, libpqEnvironment(this.access));
        }
        await this.#sleep(pause);
        pause = Math.min(pause * 2, 10_000);
      }
    }
  }

  /**
   * Gives what the spool holds of a lineage that ended, past a position: its complete segments, and its current one
   * as far as it arrived. Nothing is removed: should the agent not take them, a capture from the same position gives
   * them again; a capture of the new lineage removes them.
   */
  async *#leftovers(folder: string, from: PostgresPosition, segmentSize: number): AsyncGenerator<Segment> {
    const lineage = lineageOf(from);
    const recorded = await readFile(join(folder, LINEAGE_FILE), "utf8").catch(() => undefined);
    if (recorded?.trim() !== lineage) return;
    for (const name of (await readdir(folder)).sort()) {
      const segment = await spooledSegment(folder, name, from.systemIdentifier, segmentSize, from.timeline, from.lsn);
      if (segment !== undefined) yield segment;
    }
  }

  /**
   * Prepares the spool folder. In a folder of another lineage, the segments of the same system and of the current
   * timeline are kept: received across the switch before the last capture stopped, the slot no longer holds them.
   * Everything else goes: what the spool held of the lineage that ended was given by a capture started from a
   * position of it (leftovers), and a database created again is another system. Segments before the one the
   * capture starts from, already given, are removed.
   */
  async #prepare(folder: string, lineage: Lineage, segmentSize: number, next: bigint | undefined): Promise<void> {
    await mkdir(folder, { recursive: true });
    const recorded = await readFile(join(folder, LINEAGE_FILE), "utf8").catch(() => undefined);
    const names = await readdir(folder);
    if (recorded !== undefined && recorded.trim() !== lineage) {
      const before = parseLineage(recorded.trim());
      const now = parseLineage(lineage);
      await Promise.all(
        names.map(async (name) => {
          const wal = (COMPLETE.exec(name) ?? PARTIAL.exec(name))?.[1];
          const kept =
            wal !== undefined &&
            before.systemIdentifier === now.systemIdentifier &&
            parseWalFileName(wal, segmentSize).timeline === now.timeline;
          if (!kept) await rm(join(folder, name), { recursive: true, force: true });
        }),
      );
    } else if (next !== undefined) {
      const size = BigInt(segmentSize);
      await Promise.all(
        names.map(async (name) => {
          const wal = (COMPLETE.exec(name) ?? PARTIAL.exec(name))?.[1];
          if (wal !== undefined && parseWalFileName(wal, segmentSize).start / size < next) {
            await rm(join(folder, name), { force: true });
          }
        }),
      );
    }
    await writeFile(join(folder, LINEAGE_FILE), `${lineage}\n`);
  }
}

/** Starts capturing a database's log, from a position or from where its slot holds it. */
export function startCapture(
  access: DatabaseAccess,
  from: LogPosition | undefined,
  options: CaptureOptions,
): LogCapture {
  return new SpoolCapture(access, from, options);
}

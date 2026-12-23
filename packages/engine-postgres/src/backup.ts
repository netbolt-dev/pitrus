// Backups by `pg_basebackup` 19 (docs/adr/0013-postgresql-engine.md): one tar stream on its standard output
// (`-Ft -D -`), into which pg_basebackup puts the backup manifest last, without the log (`-X none`), which the capture
// holds. The engine reads the tar as it passes, to keep the manifest, compresses it with gzip, and gives the bytes to
// the agent; the manifest gives the backup's bounds, and is the basis of the next incremental backup.

import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { constants, createGzip } from "node:zlib";

import { type Backup, type BackupBounds, type BackupKind, type DatabaseAccess, timeRange } from "@pitrus/core";

import { identify, libpqEnvironment } from "./connection.js";
import { parseLsn, postgresLineage, postgresPosition } from "./positions.js";
import { ToolError, type RunningTool, type ToolRunner } from "./tools.js";
import { FIRST_INCREMENTAL_MAJOR } from "./versions.js";

const BLOCK = 512;
const MANIFEST = "backup_manifest";
/** The largest manifest kept in memory: about 30 million files. */
const MAX_MANIFEST_BYTES = 1024 ** 3;

/** What a backup needs from the engine. */
export interface BackupOptions {
  readonly tools: ToolRunner;
  /** A folder of the agent's volume, for the manifest an incremental backup reads. */
  readonly spoolPath: string | undefined;
  /** `fast` checkpoints at once; `spread` lets the database spread the checkpoint's writes over time. */
  readonly checkpoint: "fast" | "spread";
  /** The gzip level of the backup's bytes. */
  readonly compressionLevel: number;
}

/** Reads a number of a tar header: octal text, or base-256 for large sizes. */
function tarNumber(field: Uint8Array): number {
  if (field[0] !== undefined && (field[0] & 0x80) !== 0) {
    let value = 0;
    for (let index = 1; index < field.length; index++) {
      value = value * 256 + (field[index] ?? 0);
    }
    return value;
  }
  const text = new TextDecoder().decode(field).replaceAll("\0", "").trim();
  return text.length === 0 ? 0 : Number.parseInt(text, 8);
}

function tarName(header: Uint8Array): string {
  const field = (start: number, length: number): string => {
    const bytes = header.subarray(start, start + length);
    const end = bytes.indexOf(0);
    return new TextDecoder().decode(end === -1 ? bytes : bytes.subarray(0, end));
  };
  const name = field(0, 100);
  const magic = field(257, 5);
  const prefix = magic === "ustar" ? field(345, 155) : "";
  return prefix.length > 0 ? `${prefix}/${name}` : name;
}

/**
 * Watches a tar stream as it passes and keeps the content of one member, the backup manifest. pg_basebackup writes
 * ustar headers with names of at most 99 characters, so no extension header needs reading.
 */
export class TarWatcher {
  #header = new Uint8Array(BLOCK);
  #headerFill = 0;
  #remaining = 0;
  #padding = 0;
  #keeping: Uint8Array[] | undefined;
  #kept = 0;
  #manifest: Uint8Array | undefined;
  #ended = false;

  /** The manifest, once the stream has passed it. */
  get manifest(): Uint8Array | undefined {
    return this.#manifest;
  }

  /** Whether the stream reached the end-of-archive blocks. */
  get ended(): boolean {
    return this.#ended;
  }

  push(chunk: Uint8Array): void {
    let offset = 0;
    while (offset < chunk.length && !this.#ended) {
      if (this.#remaining > 0) {
        const take = Math.min(this.#remaining, chunk.length - offset);
        if (this.#keeping !== undefined) {
          this.#kept += take;
          if (this.#kept > MAX_MANIFEST_BYTES) {
            throw new Error("The backup manifest is too large.");
          }
          this.#keeping.push(chunk.slice(offset, offset + take));
        }
        this.#remaining -= take;
        offset += take;
        if (this.#remaining === 0 && this.#keeping !== undefined) {
          this.#manifest = Buffer.concat(this.#keeping);
          this.#keeping = undefined;
        }
        continue;
      }
      if (this.#padding > 0) {
        const take = Math.min(this.#padding, chunk.length - offset);
        this.#padding -= take;
        offset += take;
        continue;
      }
      const take = Math.min(BLOCK - this.#headerFill, chunk.length - offset);
      this.#header.set(chunk.subarray(offset, offset + take), this.#headerFill);
      this.#headerFill += take;
      offset += take;
      if (this.#headerFill < BLOCK) continue;
      this.#headerFill = 0;
      if (this.#header.every((byte) => byte === 0)) {
        this.#ended = true;
        break;
      }
      const size = tarNumber(this.#header.subarray(124, 136));
      const type = String.fromCharCode(this.#header[156] ?? 0);
      const name = tarName(this.#header);
      this.#remaining = size;
      this.#padding = (BLOCK - (size % BLOCK)) % BLOCK;
      this.#keeping = name === MANIFEST && (type === "0" || type === "\0") ? [] : undefined;
      this.#kept = 0;
      if (size === 0 && this.#keeping !== undefined) {
        this.#manifest = new Uint8Array(0);
        this.#keeping = undefined;
      }
    }
  }
}

/** What the bounds of a backup take from its manifest. */
export interface ManifestRange {
  readonly timeline: number;
  readonly start: bigint;
  readonly end: bigint;
}

interface ManifestWalRange {
  readonly Timeline?: unknown;
  readonly "Start-LSN"?: unknown;
  readonly "End-LSN"?: unknown;
}

/** Reads the log range of a backup manifest: where the backup starts and where it is consistent. */
export function manifestRange(manifest: Uint8Array): ManifestRange {
  const parsed = JSON.parse(new TextDecoder().decode(manifest)) as { "WAL-Ranges"?: unknown };
  const ranges = parsed["WAL-Ranges"];
  if (!Array.isArray(ranges) || ranges.length === 0) {
    throw new Error("The backup manifest has no WAL range.");
  }
  const first = ranges[0] as ManifestWalRange;
  const last = ranges[ranges.length - 1] as ManifestWalRange;
  if (
    typeof first["Start-LSN"] !== "string" ||
    typeof last["End-LSN"] !== "string" ||
    typeof last.Timeline !== "number"
  ) {
    throw new Error("The backup manifest has a malformed WAL range.");
  }
  return { timeline: last.Timeline, start: parseLsn(first["Start-LSN"]), end: parseLsn(last["End-LSN"]) };
}

/** Takes a backup of a database. */
export function takeBackup(
  access: DatabaseAccess,
  kind: BackupKind,
  previous: BackupBounds | undefined,
  options: BackupOptions,
): Backup {
  if (kind === "incremental" && previous?.basis === undefined) {
    throw new Error("An incremental backup needs the basis of the previous backup of its chain.");
  }
  if (kind === "incremental" && options.spoolPath === undefined) {
    throw new Error("An incremental backup needs the engine's spool folder.");
  }
  let settle: (bounds: BackupBounds) => void = () => undefined;
  let fail: (error: unknown) => void = () => undefined;
  const bounds = new Promise<BackupBounds>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  // A caller that never reads the bounds must not see an unhandled rejection; one that does still gets it.
  bounds.catch(() => undefined);

  let running: RunningTool | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  // A stream may be cancelled before its start ends, as when the agent stops while the backup identifies the system:
  // pg_basebackup then never starts, or nothing would read or interrupt it, and it would keep the agent's process alive.
  let cancelled = false;
  // Cancelling also ends the identification at once, as the capture's stop does.
  const cancelling = new AbortController();
  let basisFile: string | undefined;
  const cleanup = async (): Promise<void> => {
    if (basisFile !== undefined) await rm(basisFile, { force: true });
  };

  const content = new ReadableStream<Uint8Array>({
    async start() {
      try {
        const started = new Date();
        const identity = await identify(options.tools, access, { signal: cancelling.signal });
        const lineage = postgresLineage(identity.systemIdentifier, identity.timeline);
        const args = [
          "-D",
          "-",
          "-Ft",
          "-X",
          "none",
          "-c",
          options.checkpoint,
          "-l",
          "pitrus",
          "-w",
          "--no-estimate-size",
        ];
        if (kind === "incremental") {
          if (identity.major < FIRST_INCREMENTAL_MAJOR) {
            throw new Error(`PostgreSQL ${String(identity.major)} takes no incremental backups.`);
          }
          if (previous !== undefined && previous.lineage !== lineage) {
            throw new Error("An incremental backup builds on a backup of the same lineage: a new chain must start.");
          }
          const folder = join(options.spoolPath ?? "", ".basis");
          await mkdir(folder, { recursive: true });
          basisFile = join(folder, `${randomUUID()}.json`);
          await writeFile(basisFile, previous?.basis ?? new Uint8Array(), { mode: 0o600 });
          args.push(`--incremental=${basisFile}`);
        }
        const watcher = new TarWatcher();
        const environment = libpqEnvironment(access);
        if (cancelled) {
          await cleanup();
          return;
        }
        const tool = options.tools("pg_basebackup", args, environment);
        running = tool;
        const gzip = Duplex.toWeb(createGzip({ level: options.compressionLevel, flush: constants.Z_NO_FLUSH }));
        // Settles once the watcher has seen the whole output. The tool may exit long before: the end of its tar, which
        // holds the manifest, then still waits in the buffers between the tool and whoever reads the backup.
        let seen: () => void = () => undefined;
        const allSeen = new Promise<void>((resolve) => {
          seen = resolve;
        });
        const watched = tool.stdout.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              watcher.push(chunk);
              controller.enqueue(chunk);
            },
            flush() {
              seen();
            },
          }),
        );
        reader = watched.pipeThrough(gzip as ReadableWritablePair<Uint8Array, Uint8Array>).getReader();
        void (async () => {
          try {
            const exit = await tool.exit;
            await cleanup();
            if (exit.code !== 0) {
              throw new ToolError("pg_basebackup", exit.code, exit.stderr, environment);
            }
            // The manifest is the last member of the tar: looked for once the whole output has passed the watcher.
            await allSeen;
            const manifest = watcher.manifest;
            if (manifest === undefined) {
              throw new Error("The backup stream holds no manifest.");
            }
            // The tar's end blocks follow the manifest: a stream cut after it is not a whole backup.
            if (!watcher.ended) {
              throw new Error("The backup stream stops before the end of its archive.");
            }
            const range = manifestRange(manifest);
            const backupLineage = postgresLineage(identity.systemIdentifier, range.timeline);
            const ended = new Date();
            settle({
              kind,
              lineage: backupLineage,
              engineVersion: identity.release,
              start: postgresPosition(backupLineage, range.start),
              end: postgresPosition(backupLineage, range.end),
              times: timeRange(started, new Date(Math.max(ended.getTime(), started.getTime()))),
              // The basis of the next incremental backup, on the versions that take them only.
              ...(identity.major >= FIRST_INCREMENTAL_MAJOR ? { basis: manifest } : {}),
            });
          } catch (error) {
            fail(error);
          }
        })();
      } catch (error) {
        await cleanup();
        fail(error);
        throw error;
      }
    },
    async pull(controller) {
      if (reader === undefined) {
        controller.error(new Error("The backup did not start."));
        return;
      }
      try {
        const { done, value } = await reader.read();
        if (done) {
          // The bounds settle once pg_basebackup has exited; a failure there fails the stream too.
          await bounds;
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        running?.interrupt();
        fail(error);
        controller.error(error);
      }
    },
    async cancel(reason) {
      cancelled = true;
      cancelling.abort();
      running?.interrupt();
      await reader?.cancel(reason);
      await cleanup();
      fail(new Error("The backup was cancelled before it was read to the end."));
    },
  });

  return { kind, form: "physical", content, bounds };
}

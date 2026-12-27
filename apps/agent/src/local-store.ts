// What the agent keeps on its own volume (docs/adr/0017): the record of each database's chains, written before a
// chain's first part is stored so that a crash never forgets a chain; the segments received and not yet listed (the
// outbox), written before the capture is asked for the next one; a copy of the index parts it stored, so that a
// restart does not download them; the bounds of the latest backup, with what the next incremental one builds on,
// which the agent cannot read back from the bucket since it holds no private key; the sequence of its state; what
// it remembers of its alerts.
//
// Every file is replaced whole: written beside, flushed to the disk, then renamed over the old one.

import { randomBytes } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  type BackupBounds,
  type ChainId,
  chainId,
  changeTimes,
  type ChangeTimes,
  type DatabaseId,
  lineage,
  type Lineage,
  logPosition,
  type LogPosition,
  timeRange,
  type TimeRange,
} from "@pitrus/core";

import type { AlertMemory } from "./alerts.js";

/** Writes a file whole and durably: a crash leaves the old content or the new one, never a mix. */
export async function writeFileDurably(path: string, content: Uint8Array | string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomBytes(6).toString("hex")}.writing`;
  const file = await open(temporary, "w", 0o600);
  try {
    await file.writeFile(content);
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temporary, path);
  const folder = await open(dirname(path), "r");
  try {
    await folder.sync();
  } finally {
    await folder.close();
  }
}

async function readOptional(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

/** A chain as the agent records it. */
export interface ChainRecord {
  readonly chain: ChainId;
  /** Its lineage, unknown until its full backup ends when it is the first chain of a lineage. */
  readonly lineage?: Lineage;
  /** Whether its index is closed. */
  readonly closed: boolean;
  /** How many parts its index holds, once closed. */
  readonly parts?: number;
}

/** The bounds of the latest backup of a database, with its chain and number. */
export interface LatestBackup {
  readonly chain: ChainId;
  readonly number: number;
  readonly bounds: BackupBounds;
}

/** What the agent records of a database. */
export interface DatabaseRecord {
  /** Its chains, oldest first, until they are deleted from the bucket. */
  readonly chains: readonly ChainRecord[];
  /** The version of the engine the latest backup reported. */
  readonly engineVersion?: string;
  readonly latestBackup?: LatestBackup;
  /** The last request for a full backup the agent honoured. */
  readonly fullBackupHonoured?: string;
  /** Whether the agent released what the database held for it, once abandoned. */
  readonly released?: boolean;
  /**
   * The size of the latest full backup, or of the bytes an upload that failed had sent: the next upload sizes its parts
   * from it, so that a backup larger than 10 000 parts of the default size goes up at the next attempt.
   */
  readonly fullBackupBytes?: number;
  /**
   * The end of the last complete segment a chain listed, by lineage, closed chains included: a capture starts from it,
   * and no segment that ends before it is uploaded again.
   */
  readonly listedEnds?: Readonly<Record<string, LogPosition>>;
  /** Set while the agent clears what a database dropped (lost log), so that a kill does not leave it half done. */
  readonly recovering?: boolean;
  /**
   * Since when a full backup is due, until one ends: kept so that an agent that restarts, or that a full backup kills
   * again and again, still alerts when it stays due for too long (docs/adr/0023).
   */
  readonly fullDueSince?: Date;
}

/** A segment received and not yet listed, as the outbox keeps it. */
export interface OutboxSegment {
  /** Orders the outbox: the order the segments were received in. */
  readonly sequence: number;
  readonly name: string;
  readonly lineage: Lineage;
  readonly start: LogPosition;
  readonly end: LogPosition;
  readonly received: TimeRange;
  readonly changes?: ChangeTimes;
}

interface SerializedBounds {
  kind: BackupBounds["kind"];
  lineage: string;
  engineVersion: string;
  start: string;
  end: string;
  times: { start: string; end: string };
  basis?: string;
}

function serializeBounds(bounds: BackupBounds): SerializedBounds {
  return {
    kind: bounds.kind,
    lineage: bounds.lineage,
    engineVersion: bounds.engineVersion,
    start: bounds.start,
    end: bounds.end,
    times: { start: bounds.times.start.toISOString(), end: bounds.times.end.toISOString() },
    ...(bounds.basis === undefined ? {} : { basis: Buffer.from(bounds.basis).toString("base64") }),
  };
}

function deserializeBounds(value: SerializedBounds): BackupBounds {
  return {
    kind: value.kind,
    lineage: lineage(value.lineage),
    engineVersion: value.engineVersion,
    start: logPosition(value.start),
    end: logPosition(value.end),
    times: timeRange(new Date(value.times.start), new Date(value.times.end)),
    ...(value.basis === undefined ? {} : { basis: new Uint8Array(Buffer.from(value.basis, "base64")) }),
  };
}

/** The version of the record on the volume, which changes when an agent of an earlier version could misread it. */
const RECORD_VERSION = 1;

interface SerializedRecord {
  version: typeof RECORD_VERSION;
  chains: { chain: string; lineage?: string; closed: boolean; parts?: number }[];
  engineVersion?: string;
  latestBackup?: { chain: string; number: number; bounds: SerializedBounds };
  fullBackupHonoured?: string;
  released?: boolean;
  fullBackupBytes?: number;
  listedEnds?: Record<string, string>;
  recovering?: boolean;
  fullDueSince?: string;
}

interface SerializedSegment {
  sequence: number;
  name: string;
  lineage: string;
  start: string;
  end: string;
  received: { start: string; end: string };
  changes?: { end: string; start?: string };
}

function serializeSegment(segment: OutboxSegment): SerializedSegment {
  return {
    sequence: segment.sequence,
    name: segment.name,
    lineage: segment.lineage,
    start: segment.start,
    end: segment.end,
    received: { start: segment.received.start.toISOString(), end: segment.received.end.toISOString() },
    ...(segment.changes === undefined
      ? {}
      : {
          changes: {
            end: segment.changes.end.toISOString(),
            ...(segment.changes.start === undefined ? {} : { start: segment.changes.start.toISOString() }),
          },
        }),
  };
}

function deserializeSegment(value: SerializedSegment): OutboxSegment {
  return {
    sequence: value.sequence,
    name: value.name,
    lineage: lineage(value.lineage),
    start: logPosition(value.start),
    end: logPosition(value.end),
    received: timeRange(new Date(value.received.start), new Date(value.received.end)),
    ...(value.changes === undefined
      ? {}
      : {
          changes: changeTimes(
            new Date(value.changes.end),
            value.changes.start === undefined ? undefined : new Date(value.changes.start),
          ),
        }),
  };
}

const SEQUENCE_FILE = /^(\d{16})\.json$/u;

/** The files of one database on the agent's volume. */
export class DatabaseStore {
  #recordWrites: Promise<void> = Promise.resolve();

  constructor(readonly path: string) {}

  /**
   * The record, or none when the agent never saw the database.
   *
   * @throws If another version of the agent wrote it in a form this one does not know (docs/adr/0059): read halfway
   *   and written back, it would lose what that version kept. Nothing is written then.
   */
  async record(): Promise<DatabaseRecord | undefined> {
    const bytes = await readOptional(join(this.path, "record.json"));
    if (bytes === undefined) {
      return undefined;
    }
    const value = JSON.parse(bytes.toString("utf8")) as SerializedRecord;
    if ((value.version as number) !== RECORD_VERSION) {
      throw new Error(
        `The record of the database is of version ${String(value.version)}, which this version of the agent does not ` +
          "read: run the version that wrote it.",
      );
    }
    return {
      chains: value.chains.map((chain) => ({
        chain: chainId(chain.chain),
        ...(chain.lineage === undefined ? {} : { lineage: lineage(chain.lineage) }),
        closed: chain.closed,
        ...(chain.parts === undefined ? {} : { parts: chain.parts }),
      })),
      ...(value.engineVersion === undefined ? {} : { engineVersion: value.engineVersion }),
      ...(value.latestBackup === undefined
        ? {}
        : {
            latestBackup: {
              chain: chainId(value.latestBackup.chain),
              number: value.latestBackup.number,
              bounds: deserializeBounds(value.latestBackup.bounds),
            },
          }),
      ...(value.fullBackupHonoured === undefined ? {} : { fullBackupHonoured: value.fullBackupHonoured }),
      ...(value.released === undefined ? {} : { released: value.released }),
      ...(value.fullBackupBytes === undefined ? {} : { fullBackupBytes: value.fullBackupBytes }),
      ...(value.listedEnds === undefined
        ? {}
        : {
            listedEnds: Object.fromEntries(
              Object.entries(value.listedEnds).map(([key, end]) => [key, end as LogPosition]),
            ),
          }),
      ...(value.recovering === true ? { recovering: true } : {}),
      ...fullDueSince(value.fullDueSince),
    };
  }

  async saveRecord(record: DatabaseRecord): Promise<void> {
    const value: SerializedRecord = {
      version: RECORD_VERSION,
      chains: record.chains.map((chain) => ({
        chain: chain.chain,
        ...(chain.lineage === undefined ? {} : { lineage: chain.lineage }),
        closed: chain.closed,
        ...(chain.parts === undefined ? {} : { parts: chain.parts }),
      })),
      ...(record.engineVersion === undefined ? {} : { engineVersion: record.engineVersion }),
      ...(record.latestBackup === undefined
        ? {}
        : {
            latestBackup: {
              chain: record.latestBackup.chain,
              number: record.latestBackup.number,
              bounds: serializeBounds(record.latestBackup.bounds),
            },
          }),
      ...(record.fullBackupHonoured === undefined ? {} : { fullBackupHonoured: record.fullBackupHonoured }),
      ...(record.released === undefined ? {} : { released: record.released }),
      ...(record.fullBackupBytes === undefined ? {} : { fullBackupBytes: record.fullBackupBytes }),
      ...(record.listedEnds === undefined ? {} : { listedEnds: { ...record.listedEnds } }),
      ...(record.recovering === true ? { recovering: true } : {}),
      ...(record.fullDueSince === undefined ? {} : { fullDueSince: record.fullDueSince.toISOString() }),
    };
    // One write at a time, in the order asked: the last record asked for is the one kept.
    const write = this.#recordWrites.then(() =>
      writeFileDurably(join(this.path, "record.json"), `${JSON.stringify(value)}\n`),
    );
    this.#recordWrites = write.catch(() => undefined);
    await write;
  }

  #outbox(): string {
    return join(this.path, "outbox");
  }

  #outboxName(sequence: number): string {
    return String(sequence).padStart(16, "0");
  }

  /** Keeps a segment until it is listed: its content first, then what describes it, which makes it count. */
  async keep(segment: OutboxSegment, content: Uint8Array): Promise<void> {
    const name = this.#outboxName(segment.sequence);
    await writeFileDurably(join(this.#outbox(), `${name}.content`), content);
    await writeFileDurably(join(this.#outbox(), `${name}.json`), JSON.stringify(serializeSegment(segment)));
  }

  /** The segments kept, in the order they were received. */
  async kept(): Promise<OutboxSegment[]> {
    let names: string[];
    try {
      names = await readdir(this.#outbox());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw error;
    }
    const segments: OutboxSegment[] = [];
    for (const name of names.sort()) {
      if (!SEQUENCE_FILE.test(name)) {
        continue;
      }
      const bytes = await readFile(join(this.#outbox(), name));
      segments.push(deserializeSegment(JSON.parse(bytes.toString("utf8")) as SerializedSegment));
    }
    return segments;
  }

  async content(segment: OutboxSegment): Promise<Uint8Array> {
    return new Uint8Array(await readFile(join(this.#outbox(), `${this.#outboxName(segment.sequence)}.content`)));
  }

  /** Forgets a segment once every index that lists it has stored its part. */
  async forget(segment: OutboxSegment): Promise<void> {
    const name = this.#outboxName(segment.sequence);
    await rm(join(this.#outbox(), `${name}.json`), { force: true });
    await rm(join(this.#outbox(), `${name}.content`), { force: true });
  }

  #parts(chain: ChainId): string {
    return join(this.path, "parts", chain);
  }

  /** Keeps a copy of an index part the agent stored. */
  async keepPart(chain: ChainId, number: number, bytes: Uint8Array): Promise<void> {
    await writeFileDurably(join(this.#parts(chain), String(number).padStart(10, "0")), bytes);
  }

  /** The copies of a chain's index parts, numbered from 0 without a gap. */
  async parts(chain: ChainId): Promise<Uint8Array[]> {
    const parts: Uint8Array[] = [];
    for (;;) {
      const bytes = await readOptional(join(this.#parts(chain), String(parts.length).padStart(10, "0")));
      if (bytes === undefined) {
        return parts;
      }
      parts.push(new Uint8Array(bytes));
    }
  }

  /** Removes the copies of a closed chain's parts: the agent no longer reads them. */
  async forgetParts(chain: ChainId): Promise<void> {
    await rm(this.#parts(chain), { recursive: true, force: true });
  }
}

/** The agent's own files. */
export class AgentStore {
  constructor(readonly path: string) {}

  database(database: DatabaseId): DatabaseStore {
    return new DatabaseStore(join(this.path, "databases", database));
  }

  /** The sequence of the latest state the agent wrote, or undefined if it never wrote one here. */
  async sequence(): Promise<number | undefined> {
    const bytes = await readOptional(join(this.path, "state.json"));
    if (bytes === undefined) {
      return undefined;
    }
    return (JSON.parse(bytes.toString("utf8")) as { sequence: number }).sequence;
  }

  /** What the agent kept of its alerts (docs/adr/0023), or undefined if it kept nothing here. */
  async alerts(): Promise<AlertMemory | undefined> {
    const bytes = await readOptional(join(this.path, "alerts.json"));
    return bytes === undefined ? undefined : (JSON.parse(bytes.toString("utf8")) as AlertMemory);
  }

  async saveAlerts(memory: AlertMemory): Promise<void> {
    await writeFileDurably(join(this.path, "alerts.json"), JSON.stringify(memory));
  }

  /**
   * Records a sequence before the state that carries it is stored, so that no two states share one, and when: the
   * agent was alive then, whether the storage took the state or not.
   */
  async saveSequence(sequence: number, at: Date): Promise<void> {
    await writeFileDurably(join(this.path, "state.json"), JSON.stringify({ sequence, at: at.toISOString() }));
  }

  /** When the agent last recorded a state here, or undefined if it never did or the time cannot be read. */
  async aliveAt(): Promise<Date | undefined> {
    const bytes = await readOptional(join(this.path, "state.json"));
    if (bytes === undefined) return undefined;
    try {
      const { at } = JSON.parse(bytes.toString("utf8")) as { at?: unknown };
      const time = typeof at === "string" ? new Date(at) : undefined;
      return time === undefined || Number.isNaN(time.getTime()) ? undefined : time;
    } catch {
      return undefined;
    }
  }
}

/** The time a full backup was first seen due, when the record holds one that reads as a date. */
function fullDueSince(text: string | undefined): { fullDueSince?: Date } {
  const time = text === undefined ? undefined : new Date(text);
  return time === undefined || Number.isNaN(time.getTime()) ? {} : { fullDueSince: time };
}

// What the agent does for one database (docs/adr/0017): capture its log, keep each complete segment on disk until an
// index lists it, upload segments and backups encrypted with the key of a chain, write each chain's index, take the
// backups the schedule asks for, and close chains once nothing more goes in them. One failing database never stops
// the others: the supervisor runs a worker per database, and a worker retries what fails with a bounded backoff.
//
// The rules of the chains:
// - A segment is encrypted with the key of the newest chain of its lineage whose first index part is stored, and
//   listed by every open chain of its lineage that needs it: a chain lists the log from the start of its full backup
//   until the segment that holds the end of the next chain's full backup, then the agent closes it.
// - A new chain in the lineage of an open one stores its first part when its full backup starts, with the version
//   the agent knows, so that the log uploaded meanwhile already takes its key. The first chain of a lineage stores its
//   first part once its full backup ends, with the version and lineage the backup reports; until then, the segments
//   of that lineage stay on disk.
// - A capture that ends with its lineage hands over what it gave; the agent closes the lineage's chains, then
//   captures the database's new lineage, which starts a new chain at its full backup.

import { randomBytes } from "node:crypto";

import {
  AccessDeniedError,
  type AgentId,
  type BackupBounds,
  type BackupKind,
  backupKey,
  basisKey,
  chainId,
  type ChainHeader,
  type ChainId,
  type ChainIndex,
  currentSegmentKey,
  type DatabaseAccess,
  type DatabaseState,
  digestOf,
  type Engine,
  escapeKeyPart,
  type FullBackupReason,
  indexPartKey,
  type CurrentSegmentEntry,
  type IndexEntry,
  type IndexedSegment,
  type Lineage,
  logPrefix,
  type LogPosition,
  measuredStream,
  nextBackup,
  type ObjectStorage,
  type PublicKey,
  readChainIndex,
  sealChainKey,
  sealedKeyKey,
  type Segment,
  segmentKey,
  type SigningKey,
  staleUploads,
  type StoredIndexPart,
  type StreamEncryption,
  continueChainIndex,
  chainPrefix,
  databasePrefix,
  type DatabaseId,
  BACKUP_OVERDUE_AFTER,
  backupOverdueAfter,
} from "@pitrus/core";

import type { Alerts } from "./alerts.js";
import { ChainLog } from "./chain-log.js";
import type { ChainRecord, DatabaseRecord, DatabaseStore, OutboxSegment } from "./local-store.js";
import { errorText, type Logger } from "./log.js";
import type { DatabaseSettings } from "./settings.js";
import { backoff, intervalPassed, Limit, lineageEnded, logLost, readAll, sleep, streamOf, Wake } from "./util.js";

/** How an object is put: its expected size, and the tags of its place when the settings ask for them. */
export interface PutOptions {
  readonly expectedBytes?: number;
  readonly tags?: Readonly<Record<string, string>>;
}

/** The object storage, with the options of a put that the S3 adapter takes. */
export interface AgentStorage extends ObjectStorage {
  put(key: string, content: Uint8Array | ReadableStream<Uint8Array>, options?: PutOptions): Promise<void>;
}

/** The place of an object, for the lifecycle rules of the bucket (docs/adr/0010, glossary: object place). */
export type ObjectPlace = "index" | "sealed-key" | "backup" | "basis" | "segment" | "current-segment" | "state";

/** The tag that carries an object's place. */
export const PLACE_TAG = "pitrus-place";

/** The rhythms of the agent, in milliseconds. */
export interface AgentTiming {
  /** The shortest time between two parts of an index, but the part that closes it (docs/adr/0008). */
  readonly indexPartEvery: number;
  /** The shortest time between two uploads of the current segment. */
  readonly currentSegmentEvery: number;
  /**
   * How long the current segment goes in pieces before an upload of it is whole again (docs/adr/0062): the age of the
   * oldest object a current segment needs stays under the delay of the bucket's rules.
   */
  readonly currentSegmentWholeEvery: number;
  /** How often the worker looks at what is due. */
  readonly tick: number;
  /** The first and the longest delay before retrying what failed. */
  readonly retryMin: number;
  readonly retryMax: number;
  /** How long a failure lasts before it alerts. */
  readonly failureAlertAfter: number;
  /** How long the agent waits for a database at start-up before it alerts. */
  readonly startupGrace: number;
  /** How long the uploads of a completed segment are kept (glossary: grace period). */
  readonly staleUploadGrace: number;
  /** How often stale uploads are looked for. */
  readonly staleUploadCheck: number;
  /** How often the backup schedule is computed at most as log arrives. */
  readonly backupCheck: number;
  /** How often the log the database holds for the agent is checked. */
  readonly retentionCheck: number;
  /** How many uploads of one database run at once. */
  readonly uploadConcurrency: number;
  /**
   * How many complete segments of one database may wait in the outbox: there, the capture stops until the uploads
   * emptied half of it, and the database holds its log for the agent meanwhile, up to its own limit.
   */
  readonly outboxLimit: number;
  /**
   * How long backups wait at start for the capture's first segment, so that a full backup never starts before the
   * capture holds the log; a database that writes nothing may give none for long.
   */
  readonly firstSegmentWait: number;
  /** Past this many bytes of log held for the agent, it alerts. */
  readonly retainedLogWarning: number;
  /**
   * Past this age of the oldest segment not yet listed, it alerts (`upload-lag`), but while the segments wait for the
   * first full backup of their lineage, as they must.
   */
  readonly uploadLagWarning: number;
  /**
   * How long a full backup may stay due before it alerts (`backup-overdue`), at most: half the database's interval of
   * full backups when that is shorter.
   */
  readonly backupOverdueAfter: number;
}

/** The rhythms of a deployed agent. */
export const DEFAULT_TIMING: AgentTiming = {
  indexPartEvery: 60_000,
  currentSegmentEvery: 60_000,
  currentSegmentWholeEvery: 24 * 3_600_000,
  tick: 1000,
  retryMin: 1000,
  retryMax: 60_000,
  failureAlertAfter: 5 * 60_000,
  startupGrace: 10 * 60_000,
  staleUploadGrace: 24 * 3_600_000,
  staleUploadCheck: 3_600_000,
  backupCheck: 60_000,
  retentionCheck: 60_000,
  uploadConcurrency: 4,
  // 1 GiB of PostgreSQL's segments of 16 MiB.
  outboxLimit: 64,
  firstSegmentWait: 60_000,
  retainedLogWarning: 1024 ** 3,
  uploadLagWarning: 15 * 60_000,
  backupOverdueAfter: BACKUP_OVERDUE_AFTER,
};

/** What a worker is given. */
export interface WorkerContext {
  readonly agent: AgentId;
  readonly settings: DatabaseSettings;
  readonly engine: Engine;
  readonly storage: AgentStorage;
  readonly signingKey: SigningKey;
  readonly masterKey: PublicKey;
  readonly encryption: StreamEncryption;
  readonly store: DatabaseStore;
  readonly log: Logger;
  readonly alerts: Alerts;
  readonly timing: AgentTiming;
  readonly tagPlaces: boolean;
  readonly deleteStaleUploads: boolean;
  readonly now?: () => Date;
}

/** A chain as the worker keeps it. */
interface Chain {
  readonly chain: ChainId;
  lineage: Lineage | undefined;
  readonly key: PublicKey;
  /** Its index, once its first part is written. */
  log: ChainLog | undefined;
  /** The header of a chain whose first part waits for the end of its full backup. */
  header?: Omit<ChainHeader, "lineage" | "engine">;
  /** How many backups it lists. */
  backups: number;
  /** The start of its full backup: it lists the log after it. */
  listFrom: LogPosition | undefined;
  /** The end of the next chain's full backup: the chain closes once it lists a segment that reaches it. */
  closeAt: LogPosition | undefined;
  /** The end of the latest complete segment it lists. */
  listedEnd: LogPosition | undefined;
  /** Segments uploaded while its full backup runs, listed once its start is known. */
  awaiting: { readonly entry: IndexEntry; readonly end: LogPosition }[];
  /**
   * The last upload of each current segment the chain lists, or keeps aside, by name: where a piece it takes starts,
   * and the key it must be encrypted with (docs/adr/0062).
   */
  readonly tails: Map<string, { readonly end: LogPosition; readonly key: ChainId }>;
  closed: boolean;
  /** How many parts its index holds, for a chain closed before this run. */
  parts: number;
}

/** A segment to upload: a complete one from the outbox, or a version of the current one. */
interface Upload {
  readonly segment: OutboxSegment;
  readonly complete: boolean;
  readonly bytes?: Uint8Array;
  /**
   * The upload number of a version of the current segment, taken when it is queued: an upload retried keeps it, so
   * that the versions are listed with growing numbers in the order they were queued.
   */
  readonly number?: number;
  /**
   * The chain whose key encrypts a version of the current segment, chosen when it is queued: a piece takes the key of
   * the upload it follows (docs/adr/0062).
   */
  readonly chain?: ChainId;
  /** For a piece of the current segment, where it starts: the end of the upload queued before it. */
  readonly from?: LogPosition;
}

type Uploaded = { readonly entry: IndexEntry } | undefined;

const MAX_INDEX_PART_BYTES = 4 * 1024 * 1024;

/** A segment's name within its lineage: names repeat from one lineage to the next. */
function nameIn(lineage: Lineage, name: string): string {
  return `${lineage}\n${name}`;
}

/** The entry of a complete segment an index lists: the same object, listed again by another chain. */
function entryOf(listed: IndexedSegment): IndexEntry {
  return {
    place: "segment",
    name: listed.name,
    start: listed.start,
    end: listed.end,
    received: listed.received,
    ...(listed.changes === undefined ? {} : { changes: listed.changes }),
    size: listed.object.size,
    digest: listed.object.digest,
    encryptedWith: listed.object.encryptedWith,
  };
}

/** A new chain's identifier: the time it starts, to the millisecond, so that identifiers sort as chains follow. */
function newChainId(now: Date): ChainId {
  const text = now.toISOString().replace(/[-:]/gu, "").replace("T", "-").replace(".", "-").slice(0, 19);
  return chainId(`${text}-${randomBytes(3).toString("hex")}`);
}

/** The worker of one database. */
export class DatabaseWorker {
  readonly #context: WorkerContext;
  readonly #access: DatabaseAccess;
  readonly #now: () => Date;
  readonly #log: Logger;
  readonly #stop = new AbortController();
  readonly #wakeBackups = new Wake();
  readonly #limit: Limit;
  #record: DatabaseRecord = { chains: [] };
  #chains: Chain[] = [];
  #lineage: Lineage | undefined;
  readonly #lastEnd = new Map<Lineage, LogPosition>();
  #outboxSequence = 0;
  /** Complete segments of a lineage no chain takes yet. */
  #held: OutboxSegment[] = [];
  #listing: Promise<void> = Promise.resolve();
  /** Whether an upload was abandoned as the worker stopped: nothing is listed after it. */
  #abandonedListing = false;
  #partial: { segment: OutboxSegment; bytes: Uint8Array; uploaded?: true } | undefined;
  #partialUploadedAt = 0;
  /** The end of the last version of each current segment uploaded, by `nameIn`. */
  readonly #uploadedPartials = new Map<string, LogPosition>();
  /**
   * The last upload of each current segment this run queued, by `nameIn`: where the next piece starts, the chain whose
   * key it takes, and when the last whole upload was queued (docs/adr/0062).
   */
  readonly #lastQueued = new Map<
    string,
    { readonly end: LogPosition; readonly chain: ChainId; readonly wholeAt: number }
  >();
  /** The current segments, by `nameIn`, whose next upload is whole: a chain that needs them could not take a piece. */
  readonly #wholeNext = new Set<string>();
  readonly #uploadNumbers = new Map<string, number>();
  /** The segments whose current versions this run uploaded, and when each complete one was first listed. */
  readonly #partialNames = new Set<string>();
  readonly #listedSince = new Map<string, Date>();
  /**
   * The complete segments the newest closed chain of each lineage lists, by `nameIn`: a segment it lists that an open
   * chain still needs is listed with the same object, never uploaded again under the key the closed index names.
   */
  readonly #closedEntries = new Map<string, IndexEntry>();
  #closedThisRun: ChainIndex[] = [];
  /** What fails to upload: segments, index parts. The alert clears once neither fails. */
  /** What fails to upload: `segments`, or the index parts of a chain, by its name. */
  readonly #failingUploads = new Set<string>();
  #staleCheckedAt = 0;
  #canDelete: boolean;
  #logInterrupted = false;
  /** How many times the log broke: a full backup that started before the last break does not mend it. */
  #interruptions = 0;
  #running: BackupKind | undefined;
  #capture: { stop(): Promise<void> } | undefined;
  #lastUpload: Date | undefined;
  #retainedBytes: number | undefined;
  #pendingSince = new Map<number, Date>();
  #started = false;
  /**
   * Set from a loss of log until the agent cleared what the database dropped: the capture that failed with it gave what
   * it still held, and the capture loop recovers before any capture starts again.
   */
  #lossPending = false;
  #prunedAt = 0;
  #fromScratch = false;
  /**
   * False until the capture gives a segment: at start, and from a loss of log, the end of a lineage or a backup that
   * ended in another lineage. A full backup that starts before the capture holds the log would miss it from its start.
   */
  #capturedSinceLoss = false;
  /** Set when the outbox reached its limit: the capture stops until the uploads emptied half of it. */
  #outboxFull = false;
  /** When the worker started: at start, backups wait for the capture's first segment at most `firstSegmentWait`. */
  #startedAt = 0;
  /** Set once the capture gave a segment since the loss, end of lineage or discarded backup, as against the start. */
  #awaitingAfterBreak = false;
  /** Set while a lineage's chains close: no backup starts meanwhile. */
  #ending: Promise<void> | undefined;
  #loaded = false;
  /** Set once the worker ended, and what it still writes after a listing. */
  #finished = false;
  readonly #settling = new Set<Promise<void>>();

  constructor(context: WorkerContext) {
    this.#context = context;
    const { settings } = context;
    this.#access = {
      host: settings.host,
      port: settings.port,
      account: settings.account,
      password: settings.password,
    };
    this.#now = context.now ?? (() => new Date());
    this.#log = context.log.with({ database: settings.id });
    this.#limit = new Limit(context.timing.uploadConcurrency);
    this.#canDelete = context.deleteStaleUploads;
  }

  /** Whether the worker has read its chains: its state is then whole. */
  get loaded(): boolean {
    return this.#loaded;
  }

  get database(): DatabaseId {
    return this.#context.settings.id;
  }

  /** Runs until `stop`. */
  async run(): Promise<void> {
    await this.#load();
    if (this.#context.settings.abandoned) {
      await this.#abandon();
      return;
    }
    if (!(await this.#waitForDatabase())) {
      return;
    }
    if (this.#record.released === true) {
      this.#record = { ...this.#record, released: false };
      await this.#context.store.saveRecord(this.#record);
    }
    this.#started = true;
    this.#startedAt = this.#now().getTime();
    for (const segment of await this.#context.store.kept()) {
      this.#outboxSequence = Math.max(this.#outboxSequence, segment.sequence);
      this.#requeue(segment);
    }
    if (this.#record.recovering === true) {
      // Killed while it cleared what the database dropped: the recovery resumes before any capture.
      this.#log.warn("The agent resumes clearing what the database dropped");
      this.#lost();
    }
    await Promise.all([this.#captureLoop(), this.#tickLoop(), this.#backupLoop(), this.#retentionLoop()]);
    await this.#drain();
  }

  /** Stops the worker: the capture stops, then the waiting entries are written in a last part. */
  stop(): void {
    this.#stop.abort();
    void this.#capture?.stop();
  }

  #isPaused(): boolean {
    return this.#lossPending;
  }

  #isStopped(): boolean {
    return this.#stop.signal.aborted;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Start-up: what the agent knows of the database's chains.

  async #load(): Promise<void> {
    const { store } = this.#context;
    const record = (await store.record()) ?? (await this.#recover());
    const chains: Chain[] = [];
    const kept: ChainRecord[] = [];
    for (const item of record.chains) {
      if (item.closed) {
        chains.push(this.#closedChain(item));
        kept.push(item);
        continue;
      }
      const index = await this.#readIndex(item.chain);
      if (index === undefined) {
        // Its first part was never stored: nothing lists its objects, which go.
        await this.#deleteChainObjects(item.chain);
        continue;
      }
      if (index.closed) {
        await store.forgetParts(item.chain);
        const closed: ChainRecord = { chain: item.chain, lineage: index.lineage, closed: true, parts: index.parts };
        chains.push(this.#closedChain(closed));
        kept.push(closed);
        continue;
      }
      chains.push(this.#openChain(index));
      kept.push({ chain: item.chain, lineage: index.lineage, closed: false });
    }
    this.#record = { ...record, chains: kept };
    this.#chains = chains;
    await store.saveRecord(this.#record);

    const open = chains.filter((chain) => !chain.closed && chain.log !== undefined);
    // An older open chain closes at the end of the full backup of the next one.
    for (let i = 0; i < open.length - 1; i++) {
      const next = open.slice(i + 1).find((chain) => chain.backups > 0 && chain.lineage === open[i]?.lineage);
      const older = open[i];
      if (older !== undefined && next !== undefined) {
        older.closeAt = next.log?.index?.backups[0]?.end;
      }
    }
    this.#lineage = open.at(-1)?.lineage;
    for (const chain of open) {
      const index = chain.log?.index;
      if (index === undefined || chain.lineage === undefined) continue;
      for (const segment of index.segments) {
        this.#advanceEnd(chain.lineage, segment.end);
        if (segment.upload !== undefined) {
          const named = nameIn(chain.lineage, segment.name);
          this.#uploadNumbers.set(named, Math.max(this.#uploadNumbers.get(named) ?? 0, segment.upload + 1));
          if (!segment.complete) {
            this.#uploadedPartials.set(named, segment.end);
          }
        }
      }
    }
    for (const segment of await store.kept()) {
      this.#advanceEnd(segment.lineage, segment.end);
    }
    // The log some chain listed, closed ones included: a capture never starts before it, nor is it uploaded again.
    for (const [listed, end] of Object.entries(this.#record.listedEnds ?? {})) {
      this.#advanceEnd(listed as Lineage, end);
    }
    for (const lineage of new Set(open.map((chain) => chain.lineage))) {
      const newest = this.#record.chains.findLast((item) => item.closed && item.lineage === lineage);
      const index = newest === undefined ? undefined : await this.#readIndex(newest.chain);
      if (index !== undefined) this.#rememberClosed(index);
    }
    this.#loaded = true;
    this.#log.info("Database loaded", {
      chains: chains.length,
      open: open.length,
    });
  }

  #advanceEnd(lineage: Lineage, end: LogPosition): void {
    const last = this.#lastEnd.get(lineage);
    if (last === undefined || this.#context.engine.compare(end, last) > 0) {
      this.#lastEnd.set(lineage, end);
    }
  }

  #closedChain(record: ChainRecord): Chain {
    return {
      chain: record.chain,
      lineage: record.lineage,
      key: "" as PublicKey,
      log: undefined,
      backups: 0,
      listFrom: undefined,
      closeAt: undefined,
      listedEnd: undefined,
      awaiting: [],
      tails: new Map(),
      closed: true,
      parts: record.parts ?? 0,
    };
  }

  #openChain(index: ChainIndex): Chain {
    const log = ChainLog.resume(index, this.#context.signingKey, this.#sink);
    let listedEnd: LogPosition | undefined;
    for (const segment of index.segments) {
      if (segment.complete && (listedEnd === undefined || this.#context.engine.compare(segment.end, listedEnd) > 0)) {
        listedEnd = segment.end;
      }
    }
    return {
      chain: index.chain,
      lineage: index.lineage,
      key: index.chainKey,
      log,
      backups: index.backups.length,
      listFrom: index.backups[0]?.start,
      closeAt: undefined,
      listedEnd,
      awaiting: [],
      tails: new Map(),
      closed: false,
      parts: index.parts,
    };
  }

  /** Reads a chain's index from the agent's copies of its parts, then the parts stored after them. */
  async #readIndex(chain: ChainId): Promise<ChainIndex | undefined> {
    const { agent, settings, store, storage, signingKey } = this.#context;
    const identity = { agent, database: settings.id, chain };
    const local = await store.parts(chain);
    const parts: StoredIndexPart[] = local.map((bytes, number) => ({
      key: indexPartKey(agent, settings.id, chain, number),
      bytes,
    }));
    let reading = readChainIndex(parts, identity, signingKey.verifyingKey);
    if (reading.refusal !== undefined || (reading.index === undefined && parts.length > 0)) {
      // A copy the agent cannot read again: read every part from the bucket.
      reading = {};
    }
    let index = reading.index;
    for (;;) {
      const number = index?.parts ?? 0;
      const key = indexPartKey(agent, settings.id, chain, number);
      const object = await storage.get(key);
      if (object === undefined) {
        return index;
      }
      const bytes = await readAll(object.content);
      if (bytes.length > MAX_INDEX_PART_BYTES) {
        throw new Error(`An index part is larger than an index part can be (${key}).`);
      }
      const next =
        index === undefined
          ? readChainIndex([{ key, bytes }], identity, signingKey.verifyingKey)
          : continueChainIndex(index, [{ key, bytes }], signingKey.verifyingKey);
      if (next.refusal !== undefined || next.index === undefined) {
        throw new Error(`The agent cannot read a part of its own index (${key}).`);
      }
      await store.keepPart(chain, number, bytes);
      index = next.index;
    }
  }

  /** Rebuilds the record of the chains from the bucket, when the agent's volume lost it. */
  async #recover(): Promise<DatabaseRecord> {
    const { agent, settings, storage } = this.#context;
    const prefix = `${databasePrefix(agent, settings.id)}chains/`;
    const chains = new Set<string>();
    for await (const key of storage.list(prefix)) {
      const chain = key.slice(prefix.length).split("/")[0];
      if (chain !== undefined && chain.length > 0) chains.add(chain);
    }
    const record: ChainRecord[] = [];
    // Chain identifiers start with the time they were made: their order is the chains' order.
    for (const text of [...chains].sort()) {
      let chain: ChainId;
      try {
        chain = chainId(text);
      } catch {
        continue;
      }
      const index = await this.#readIndex(chain);
      if (index === undefined) {
        record.push({ chain, closed: false });
      } else {
        record.push({
          chain,
          lineage: index.lineage,
          closed: index.closed,
          ...(index.closed ? { parts: index.parts } : {}),
        });
      }
    }
    // A database the agent starts on has no record and no chain yet: only a record lost with chains in the bucket is
    // worth a warning.
    if (record.length > 0) {
      this.#log.warn("The agent's record of the database was missing: rebuilt from the bucket", {
        chains: record.length,
      });
    } else {
      this.#log.info("The database has no record and no chain yet: the agent starts it afresh");
    }
    return { chains: record };
  }

  async #deleteChainObjects(chain: ChainId): Promise<void> {
    const { agent, settings, storage, store } = this.#context;
    const prefix = chainPrefix(agent, settings.id, chain);
    const keys: string[] = [];
    for await (const key of storage.list(prefix)) keys.push(key);
    for (const key of keys) await storage.delete(key);
    await store.forgetParts(chain);
    this.#log.info("Removed a chain that never started", { chain, objects: keys.length });
  }

  async #waitForDatabase(): Promise<boolean> {
    let started = this.#now().getTime();
    let failures = 0;
    for (;;) {
      if (this.#isStopped()) {
        return false;
      }
      if (await this.#ready()) {
        this.#context.alerts.resolved("database-unreachable", this.#identity);
        return true;
      }
      failures++;
      const now = this.#now().getTime();
      // A clock set back starts the grace over, rather than adding what it went back by.
      started = Math.min(started, now);
      if (now - started >= this.#context.timing.startupGrace) {
        this.#context.alerts.failing("database-unreachable", this.#identity, { now: true });
      }
      await sleep(backoff(failures, this.#context.timing.retryMin, this.#context.timing.retryMax), this.#stop.signal);
    }
  }

  async #ready(): Promise<boolean> {
    try {
      return await this.#context.engine.ready(this.#access);
    } catch {
      return false;
    }
  }

  get #identity(): { readonly id: DatabaseId; readonly name?: string } {
    const { settings } = this.#context;
    return { id: settings.id, ...(settings.name === undefined ? {} : { name: settings.name }) };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The capture.

  async #captureLoop(): Promise<void> {
    let failures = 0;
    while (!this.#isStopped()) {
      if (this.#lossPending) {
        await this.#recoverLoss();
        continue;
      }
      if (this.#outboxFull) {
        await this.#outboxRoom();
        continue;
      }
      const from = this.#captureFrom();
      let capture: { segments: AsyncIterable<Segment>; stop(): Promise<void> } | undefined;
      try {
        capture = this.#context.engine.capture(this.#access, from);
        this.#capture = capture;
        // A loss seen while the capture started: it stops at once.
        if (this.#isPaused()) void capture.stop();
        for await (const segment of capture.segments) {
          if (this.#isStopped()) break;
          await this.#receive(segment);
          // A segment of a capture stopped for a loss of log comes before the loss: only the next capture's first
          // segment lets the full backup start.
          if (!this.#capturedSinceLoss && !this.#isPaused()) {
            this.#capturedSinceLoss = true;
            this.#awaitingAfterBreak = false;
            this.#wakeBackups.raise();
          }
          if (failures > 0) {
            failures = 0;
            this.#context.alerts.resolved("capture-failing", this.#identity);
            this.#context.alerts.resolved("database-unreachable", this.#identity);
          }
        }
        if (!this.#isStopped() && !this.#isPaused() && !this.#isOutboxFull()) {
          throw new Error("The capture ended without being stopped.");
        }
      } catch (error) {
        if (this.#isStopped()) break;
        if (logLost(error)) {
          // The capture gave everything it still held first: the loop clears what the database dropped.
          if (!this.#isPaused()) {
            this.#log.warn("The database dropped log it held for the agent");
            this.#lost();
          }
          continue;
        }
        if (this.#isPaused()) continue;
        // A capture stopped for a full outbox may end with an error: the next one starts once there is room.
        if (this.#isOutboxFull() && !lineageEnded(error)) continue;
        if (lineageEnded(error)) {
          this.#log.info("The database left its lineage");
          await this.#endLineage();
          continue;
        }
        failures++;
        const reachable = await this.#ready();
        this.#context.alerts.failing(reachable ? "capture-failing" : "database-unreachable", this.#identity, {
          error,
        });
        this.#log.warn("The capture failed", { error: errorText(error), failures, reachable });
        await sleep(backoff(failures, this.#context.timing.retryMin, this.#context.timing.retryMax), this.#stop.signal);
      } finally {
        this.#capture = undefined;
        await capture?.stop().catch(() => undefined);
      }
    }
  }

  async #receive(segment: Segment): Promise<void> {
    const { engine, store } = this.#context;
    // The content is read whole before anything else: the capture may drop it once asked for the next segment.
    const bytes = await readAll(segment.content);
    if (this.#lineage === undefined) {
      this.#lineage = segment.lineage;
    } else if (this.#lineage !== segment.lineage) {
      // A capture gives only the lineage of the position it starts from: anything else is a fault, never filed.
      throw new Error("The capture gave a segment of another lineage than the one it follows.");
    }
    const last = this.#lastEnd.get(segment.lineage);
    if (last !== undefined && engine.compare(segment.end, last) <= 0) {
      this.#log.warn("Refused a segment that ends no later than the log kept", { segment: segment.name });
      return;
    }
    const kept = this.#keptEnd(segment.lineage, segment.name);
    if (kept !== undefined && engine.compare(segment.end, kept) < 0) {
      // A version given again replaces the one kept, as long or longer: as long, it proves later change times, as on
      // a quiet database. The index keeps the latest change times of a segment's versions.
      this.#log.warn("Refused a version of a segment shorter than the one kept", {
        segment: segment.name,
      });
      return;
    }
    const described: OutboxSegment = {
      sequence: this.#outboxSequence + 1,
      name: segment.name,
      lineage: segment.lineage,
      start: segment.start,
      end: segment.end,
      received: segment.received,
      ...(segment.changes === undefined ? {} : { changes: segment.changes }),
    };
    if (!segment.complete) {
      this.#partial = { segment: described, bytes };
      return;
    }
    if (last !== undefined && !engine.continues(last, segment.start) && engine.compare(segment.start, last) > 0) {
      this.#interrupted("log-gap");
    }
    this.#outboxSequence = described.sequence;
    await store.keep(described, bytes);
    this.#pendingSince.set(described.sequence, described.received.end);
    this.#lastEnd.set(segment.lineage, segment.end);
    if (this.#partial?.segment.name === segment.name) {
      this.#partial = undefined;
    }
    // Complete, the segment has no more pieces.
    this.#lastQueued.delete(nameIn(segment.lineage, segment.name));
    this.#wholeNext.delete(nameIn(segment.lineage, segment.name));
    // The bytes stay on disk: an upload reads them from the outbox when its turn comes, so that a storage that does not
    // answer fills the volume, up to the outbox's limit, and never the memory.
    this.#route(described);
    this.#wakeBackupsSoon();
    // At its limit, the outbox stops the capture: the database then holds its log for the agent, up to its own limit,
    // where the receiver would have filled the agent's volume. What the stopping capture still gives is kept.
    if (!this.#outboxFull && this.#pendingSince.size >= this.#context.timing.outboxLimit) {
      this.#outboxFull = true;
      this.#log.warn("The outbox is full: the capture stops, and the database holds its log meanwhile");
      void this.#capture?.stop();
    }
  }

  /** Whether the outbox stopped the capture; a method, since the capture's stop sets it while the loop waits. */
  #isOutboxFull(): boolean {
    return this.#outboxFull;
  }

  /** A segment kept in the outbox before the start, waiting for its upload again: it counts as one received. */
  #requeue(segment: OutboxSegment): void {
    this.#pendingSince.set(segment.sequence, segment.received.end);
    this.#route(segment);
  }

  /** Waits until the uploads emptied half of the outbox, then lets the capture start again from the log kept. */
  async #outboxRoom(): Promise<void> {
    while (this.#pendingSince.size > this.#context.timing.outboxLimit / 2 && !this.#isStopped()) {
      await sleep(this.#context.timing.tick, this.#stop.signal);
    }
    if (this.#isStopped()) return;
    this.#outboxFull = false;
    this.#log.info("The outbox has room again: the capture starts");
  }

  /** The log has a gap: the chain cannot restore past it until a full backup starts a new one. */
  #interrupted(kind: "log-gap" | "log-lost"): void {
    this.#logInterrupted = true;
    this.#interruptions++;
    this.#context.alerts.failing(kind, this.#identity, { now: true });
    this.#wakeBackups.raise();
  }

  #lastBackupCheck = 0;

  #wakeBackupsSoon(): void {
    const now = this.#now().getTime();
    if (now - this.#lastBackupCheck >= this.#context.timing.backupCheck) {
      this.#lastBackupCheck = now;
      this.#wakeBackups.raise();
    }
  }

  /** Closes the chains of the lineage the capture followed, once what it gave is listed. */
  async #endLineage(): Promise<void> {
    const lineage = this.#lineage;
    if (lineage === undefined) {
      return;
    }
    let done: () => void = () => undefined;
    this.#ending = new Promise((resolve) => {
      done = resolve;
    });
    // The full backup that starts the next lineage's chain waits for the next capture's first segment, as after lost
    // log: started before the capture holds the new lineage's log, its chain would miss the log from its start.
    this.#capturedSinceLoss = false;
    this.#awaitingAfterBreak = true;
    try {
      await this.#closeLineage(lineage);
    } finally {
      this.#ending = undefined;
      done();
    }
    this.#wakeBackups.raise();
  }

  /** Lists what the lineage gave, then closes its chains durably: nothing starts on the next lineage before. */
  async #closeLineage(lineage: Lineage): Promise<void> {
    const partial = this.#partial;
    if (partial?.segment.lineage === lineage) {
      this.#uploadPartial(true);
    }
    this.#partial = undefined;
    await this.#listing;
    for (const chain of this.#chains) {
      if (chain.lineage === lineage && !chain.closed && chain.log !== undefined) {
        await this.#close(chain);
      }
    }
    this.#lineage = undefined;
  }

  /**
   * Where a capture starts: the end of the last log kept, a complete segment or a version of the current one, else the
   * start of the lineage's latest full backup. The capture gives again only versions longer than that position.
   */
  #captureFrom(): LogPosition | undefined {
    const lineage = this.#lineage;
    if (lineage === undefined || this.#fromScratch) {
      // After lost log, from what the database holds now.
      this.#fromScratch = false;
      return undefined;
    }
    const { engine } = this.#context;
    let from = this.#lastEnd.get(lineage);
    const partial = this.#partial?.segment;
    const ends = [
      ...(partial?.lineage === lineage ? [partial.end] : []),
      ...[...this.#uploadedPartials].filter(([named]) => named.startsWith(nameIn(lineage, ""))).map(([, end]) => end),
    ];
    for (const end of ends) {
      if (from === undefined || engine.compare(end, from) > 0) from = end;
    }
    if (from !== undefined) return from;
    for (let i = this.#chains.length - 1; i >= 0; i--) {
      const chain = this.#chains[i];
      if (chain?.lineage === lineage && chain.listFrom !== undefined) return chain.listFrom;
    }
    return undefined;
  }

  /** The end of the version of a segment the agent keeps in memory or uploaded last, if any. */
  #keptEnd(lineage: Lineage, name: string): LogPosition | undefined {
    const partial = this.#partial?.segment;
    const inMemory = partial?.lineage === lineage && partial.name === name ? partial.end : undefined;
    const uploaded = this.#uploadedPartials.get(nameIn(lineage, name));
    if (inMemory === undefined) return uploaded;
    if (uploaded === undefined) return inMemory;
    return this.#context.engine.compare(inMemory, uploaded) >= 0 ? inMemory : uploaded;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Uploads and listing.

  /** Sends a segment on its way: uploaded now if a chain of its lineage takes it, held on disk otherwise. */
  #route(segment: OutboxSegment, bytes?: Uint8Array): void {
    // Behind a segment held for its lineage, a segment waits too: the chain lists its log in the order received.
    if (
      this.#encryptingChain(segment.lineage) === undefined ||
      this.#held.some((held) => held.lineage === segment.lineage)
    ) {
      this.#held.push(segment);
      return;
    }
    this.#enqueue({ segment, complete: true, ...(bytes === undefined ? {} : { bytes }) });
  }

  #enqueue(upload: Upload): void {
    const uploaded = this.#limit.run(() => this.#upload(upload));
    uploaded.catch(() => undefined);
    this.#listing = this.#listing.then(async () => {
      const result = await uploaded;
      if (result === undefined) {
        // An upload abandoned as the worker stops goes again at the next start: what follows it, uploaded or not,
        // waits for it there, so that the chain never lists a segment after a later one.
        if (this.#isStopped()) this.#abandonedListing = true;
        return;
      }
      if (!this.#abandonedListing) {
        this.#list(upload, result.entry);
      }
    });
  }

  /** The newest chain of a lineage whose index has its first part: it encrypts the log uploaded now. */
  #encryptingChain(lineage: Lineage): Chain | undefined {
    for (let i = this.#chains.length - 1; i >= 0; i--) {
      const chain = this.#chains[i];
      if (chain?.lineage === lineage && !chain.closed && chain.log !== undefined) {
        return chain;
      }
    }
    return undefined;
  }

  #place(place: ObjectPlace): PutOptions {
    return this.#context.tagPlaces ? { tags: { [PLACE_TAG]: place } } : {};
  }

  async #upload(upload: Upload): Promise<Uploaded> {
    const { agent, settings, encryption, storage, store, timing } = this.#context;
    const { segment } = upload;
    let piece: Uint8Array | undefined;
    if (upload.from !== undefined && upload.bytes !== undefined) {
      try {
        piece = await this.#context.engine.segmentPiece(upload.bytes, segment.start, upload.from);
      } catch (error) {
        // A fault of the engine: the next upload of the segment is whole, and holds this one's log.
        this.#wholeNext.add(nameIn(segment.lineage, segment.name));
        this.#log.warn("A piece of the current segment could not be cut", { error: errorText(error) });
        return undefined;
      }
    }
    const existing = upload.complete ? this.#listedComplete(segment) : undefined;
    if (existing !== undefined) {
      // Listed before a restart that came before the outbox forgot it, by an open chain or the closed one before: the
      // same object, never written again.
      return { entry: existing };
    }
    if (upload.complete && this.#encryptingChain(segment.lineage) !== undefined && !this.#needed(segment)) {
      // No open chain needs it: an object written now could only take a key a closed chain lists.
      this.#pendingSince.delete(segment.sequence);
      await store.forget(segment);
      return undefined;
    }
    let failures = 0;
    for (;;) {
      if (this.#isStopped()) {
        return undefined;
      }
      const chain =
        upload.chain === undefined
          ? this.#encryptingChain(segment.lineage)
          : this.#chains.find((item) => item.chain === upload.chain && !item.closed && item.log !== undefined);
      if (chain === undefined) {
        // The lineage's chains closed meanwhile, or the chain whose key a version of the current segment takes:
        // nothing lists it any more, and the next version goes under the key of the chain that takes the log then.
        return undefined;
      }
      try {
        const bytes = piece ?? upload.bytes ?? (await store.content(segment));
        const upload_ = upload.complete ? undefined : upload.number;
        const key =
          upload_ === undefined
            ? segmentKey(agent, settings.id, segment.lineage, segment.name, chain.chain)
            : currentSegmentKey(agent, settings.id, segment.lineage, segment.name, chain.chain, upload_);
        const { stream, measure } = measuredStream(await encryption.encrypt(streamOf(bytes), [chain.key]));
        await storage.put(key, stream, this.#place(upload.complete ? "segment" : "current-segment"));
        const { size, digest } = await measure;
        this.#lastUpload = this.#now();
        this.#uploadsWork("segments");
        const common = {
          name: segment.name,
          start: segment.start,
          end: segment.end,
          received: segment.received,
          ...(segment.changes === undefined ? {} : { changes: segment.changes }),
          size,
          digest,
          encryptedWith: chain.chain,
        };
        return {
          entry:
            upload_ === undefined
              ? { place: "segment", ...common }
              : {
                  place: "current-segment",
                  upload: upload_,
                  ...(upload.from === undefined ? {} : { from: upload.from }),
                  ...common,
                },
        };
      } catch (error) {
        failures++;
        this.#uploadsFail("segments", error);
        this.#log.warn("An upload failed", { error: errorText(error), failures });
        await sleep(backoff(failures, timing.retryMin, timing.retryMax), this.#stop.signal);
      }
    }
  }

  #uploadsWork(what: string): void {
    this.#failingUploads.delete(what);
    if (this.#failingUploads.size === 0) {
      this.#context.alerts.resolved("upload-failing", this.#identity);
    }
  }

  #uploadsFail(what: string, error: unknown): void {
    this.#failingUploads.add(what);
    this.#context.alerts.failing("upload-failing", this.#identity, { error });
  }

  #nextUpload(name: string): number {
    const number = this.#uploadNumbers.get(name) ?? 0;
    this.#uploadNumbers.set(name, number + 1);
    return number;
  }

  /** The entry of a complete segment an open chain already lists. */
  #listedComplete(segment: OutboxSegment): IndexEntry | undefined {
    for (const chain of this.#chains) {
      if (chain.closed || chain.log === undefined || chain.lineage !== segment.lineage) continue;
      const listed = chain.log.index?.segments.find((item) => item.name === segment.name && item.complete);
      if (listed !== undefined) return entryOf(listed);
    }
    return this.#closedEntries.get(nameIn(segment.lineage, segment.name));
  }

  /** Keeps the complete segments a closed chain lists, as the newest closed chain of its lineage. */
  #rememberClosed(index: ChainIndex): void {
    for (const [named] of this.#closedEntries) {
      if (named.startsWith(nameIn(index.lineage, ""))) this.#closedEntries.delete(named);
    }
    for (const segment of index.segments) {
      if (segment.complete) this.#closedEntries.set(nameIn(index.lineage, segment.name), entryOf(segment));
    }
  }

  /**
   * Whether a segment may be listed with nothing kept before it: unless the newest open chain of its lineage lists no
   * log yet and the segment starts after the log that chain needs, which a complete segment still has to give.
   */
  #coversChainStart(segment: OutboxSegment): boolean {
    const chain = this.#encryptingChain(segment.lineage);
    const from = chain?.listedEnd === undefined ? chain?.listFrom : undefined;
    return from === undefined || this.#context.engine.compare(segment.start, from) <= 0;
  }

  /** Whether an open chain of the segment's lineage needs it: one whose log starts before its end, or not known yet. */
  #needed(segment: OutboxSegment): boolean {
    const { engine } = this.#context;
    return this.#chains.some(
      (chain) =>
        !chain.closed &&
        chain.log !== undefined &&
        chain.lineage === segment.lineage &&
        (chain.listFrom === undefined || engine.compare(segment.end, chain.listFrom) > 0),
    );
  }

  /** Records, durably, that a chain lists the log of a lineage up to a complete segment's end. */
  async #noteListed(segment: OutboxSegment): Promise<void> {
    const ends = this.#record.listedEnds ?? {};
    const listed = ends[segment.lineage];
    if (listed !== undefined && this.#context.engine.compare(segment.end, listed) <= 0) return;
    this.#record = { ...this.#record, listedEnds: { ...ends, [segment.lineage]: segment.end } };
    await this.#context.store.saveRecord(this.#record);
  }

  /** Lists an uploaded segment in the chains that need it, in log order since the listing runs one at a time. */
  #list(upload: Upload, entry: IndexEntry): void {
    const { engine } = this.#context;
    const { segment } = upload;
    const waits: Promise<void>[] = [];
    const closing: Chain[] = [];
    for (const chain of this.#chains) {
      if (chain.closed || chain.log === undefined || chain.lineage !== segment.lineage) continue;
      if (upload.complete && chain.log.index?.segments.some((item) => item.name === segment.name && item.complete)) {
        continue;
      }
      if (chain.listFrom !== undefined && engine.compare(segment.end, chain.listFrom) <= 0) continue;
      if (entry.place === "current-segment") {
        if (!this.#takes(chain, entry)) {
          // The chain needs the segment, and lists none of it that the version follows: the next one is whole.
          this.#wholeNext.add(nameIn(segment.lineage, segment.name));
          continue;
        }
        chain.tails.set(segment.name, { end: entry.end, key: entry.encryptedWith });
      } else {
        chain.tails.delete(segment.name);
      }
      if (chain.listFrom === undefined) {
        // Its full backup runs: whether it needs the segment is known once the backup ends.
        chain.awaiting.push({ entry, end: segment.end });
        continue;
      }
      waits.push(chain.log.add(entry));
      if (upload.complete) {
        chain.listedEnd = segment.end;
        if (chain.closeAt !== undefined && engine.compare(segment.end, chain.closeAt) >= 0) {
          closing.push(chain);
        }
      }
    }
    for (const chain of closing) void this.#close(chain);
    void Promise.all(waits).then(
      async () => {
        // Once the worker ended, nothing more is written: the next start reads the outbox again.
        if (upload.complete && !this.#finished) {
          let done: () => void = () => undefined;
          const settling = new Promise<void>((resolve) => {
            done = resolve;
          });
          this.#settling.add(settling);
          try {
            if (waits.length > 0) await this.#noteListed(segment);
            this.#pendingSince.delete(segment.sequence);
            if (entry.place === "segment") {
              this.#listedSince.set(
                segmentKey(this.#context.agent, this.database, segment.lineage, segment.name, entry.encryptedWith),
                this.#now(),
              );
            }
            await this.#context.store.forget(segment);
          } finally {
            this.#settling.delete(settling);
            done();
          }
        }
      },
      () => undefined,
    );
  }

  /**
   * Whether a chain takes a version of the current segment: never one under the key of the chain before it, which the
   * log leaves for the later chain's (docs/adr/0008); a piece, only when the chain lists, or keeps aside, the upload it
   * follows, under the same key (docs/adr/0062).
   */
  #takes(chain: Chain, entry: CurrentSegmentEntry): boolean {
    if (entry.encryptedWith === chain.log?.header.previousChain) return false;
    if (entry.from === undefined) return true;
    const tail = chain.tails.get(entry.name);
    return tail?.end === entry.from && tail.key === entry.encryptedWith;
  }

  /**
   * Uploads the current segment if it moved on since its last upload, at most once per interval: a piece, what it
   * gained since the upload this run queued before, under that upload's key, unless it is the first upload of the
   * segment in this run, its last whole upload is `currentSegmentWholeEvery` old, a chain that needs it could not take
   * a piece, or the log takes another chain's key now (docs/adr/0062).
   */
  #uploadPartial(force = false): void {
    const partial = this.#partial;
    const now = this.#now().getTime();
    if (
      partial === undefined ||
      partial.uploaded === true ||
      (!force && !intervalPassed(this.#context.timing.currentSegmentEvery, this.#partialUploadedAt, now))
    ) {
      return;
    }
    const { engine } = this.#context;
    const { segment } = partial;
    const last = this.#lastEnd.get(segment.lineage);
    if (last !== undefined && engine.compare(segment.end, last) <= 0) {
      return;
    }
    // Never ahead of the log kept, so that a chain lists its log in order: a version waits for the complete segment
    // before it, as when a capture of a new lineage gives the current segment before the one it follows.
    if (this.#held.some((held) => held.lineage === segment.lineage)) {
      // A complete segment of its lineage waits for its chain: the version goes after it.
      return;
    }
    const follows =
      last === undefined
        ? this.#coversChainStart(segment)
        : engine.compare(segment.start, last) <= 0 || engine.continues(last, segment.start);
    if (!follows) {
      return;
    }
    const named = nameIn(segment.lineage, segment.name);
    const uploaded = this.#uploadedPartials.get(named);
    // Each version is uploaded once, and never one shorter than an upload before it.
    if (uploaded !== undefined && engine.compare(segment.end, uploaded) < 0) {
      return;
    }
    const chain = this.#encryptingChain(segment.lineage);
    if (chain === undefined) {
      return;
    }
    const base = this.#lastQueued.get(named);
    const from =
      base?.chain === chain.chain &&
      !this.#wholeNext.has(named) &&
      now - base.wholeAt < this.#context.timing.currentSegmentWholeEvery &&
      engine.compare(segment.end, base.end) >= 0
        ? base.end
        : undefined;
    this.#wholeNext.delete(named);
    this.#lastQueued.set(named, {
      end: segment.end,
      chain: chain.chain,
      wholeAt: from === undefined || base === undefined ? now : base.wholeAt,
    });
    this.#partialUploadedAt = now;
    partial.uploaded = true;
    this.#uploadedPartials.set(named, segment.end);
    this.#partialNames.add(named);
    this.#enqueue({
      segment,
      complete: false,
      bytes: partial.bytes,
      number: this.#nextUpload(named),
      chain: chain.chain,
      ...(from === undefined ? {} : { from }),
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Index parts.

  readonly #sink = async (chain: ChainId, number: number, part: { key: string; bytes: Uint8Array }): Promise<void> => {
    await this.#context.storage.put(part.key, part.bytes, this.#place("index"));
    await this.#context.store.keepPart(chain, number, part.bytes);
  };

  async #close(chain: Chain): Promise<void> {
    const log = chain.log;
    if (log === undefined || chain.closed) {
      return;
    }
    chain.closed = true;
    let failures = 0;
    for (;;) {
      try {
        await log.flush(this.#now(), { close: true });
        this.#uploadsWork(`parts:${chain.chain}`);
        break;
      } catch (error) {
        failures++;
        this.#uploadsFail(`parts:${chain.chain}`, error);
        if (this.#isStopped() && failures > 3) {
          // The part waits: the next start reads the index open and closes it.
          chain.closed = false;
          return;
        }
        await sleep(backoff(failures, this.#context.timing.retryMin, this.#context.timing.retryMax));
      }
    }
    const index = log.index;
    if (index !== undefined) {
      this.#closedThisRun.push(index);
      this.#rememberClosed(index);
    }
    chain.parts = log.parts;
    this.#record = {
      ...this.#record,
      chains: this.#record.chains.map((item) =>
        item.chain === chain.chain
          ? {
              chain: item.chain,
              ...(chain.lineage === undefined ? {} : { lineage: chain.lineage }),
              closed: true,
              parts: log.parts,
            }
          : item,
      ),
    };
    await this.#context.store.saveRecord(this.#record);
    await this.#context.store.forgetParts(chain.chain);
    this.#log.info("Chain closed", { chain: chain.chain, parts: log.parts });
  }

  async #tickLoop(): Promise<void> {
    const { timing } = this.#context;
    while (!this.#isStopped()) {
      await sleep(timing.tick, this.#stop.signal);
      if (this.#isStopped()) break;
      this.#uploadPartial();
      const now = this.#now();
      for (const chain of this.#chains) {
        if (chain.log !== undefined && !chain.closed && chain.log.due(now, timing.indexPartEvery)) {
          try {
            await chain.log.flush(now);
            this.#uploadsWork(`parts:${chain.chain}`);
          } catch (error) {
            this.#uploadsFail(`parts:${chain.chain}`, error);
            this.#log.warn("An index part could not be stored", { chain: chain.chain, error: errorText(error) });
          }
        }
      }
      if (now.getTime() - this.#staleCheckedAt >= timing.staleUploadCheck) {
        this.#staleCheckedAt = now.getTime();
        // Housekeeping: a storage cut off must not stop the worker, its capture and its alerts with it. It is tried
        // again at the next check; the failed uploads alert on their own.
        try {
          await this.#deleteStaleUploads();
        } catch (error) {
          this.#log.warn("The stale uploads could not be looked for", { error: errorText(error) });
        }
      }
      if (now.getTime() - this.#prunedAt >= timing.staleUploadCheck) {
        this.#prunedAt = now.getTime();
        await this.#forgetDeletedChains();
      }
      this.#watchDelays(now);
    }
  }

  /**
   * Alerts on what falls behind without failing (architecture, section 3.6): log that waits too long to be listed,
   * and a full backup due for too long, whatever holds it back. A backup that fails alerts on its own.
   */
  #watchDelays(now: Date): void {
    const { alerts, timing, settings } = this.#context;
    const oldest = this.#oldestPending(now);
    // The segments of a lineage whose first chain has no stored part yet wait for its full backup, as they must.
    const waiting = this.#lineage !== undefined && this.#encryptingChain(this.#lineage) === undefined;
    if (oldest !== undefined && !waiting && now.getTime() - oldest > timing.uploadLagWarning) {
      alerts.failing("upload-lag", this.#identity, { now: true });
    } else {
      alerts.resolved("upload-lag", this.#identity);
    }
    const overdueAfter = backupOverdueAfter(settings.schedule.fullEvery, timing.backupOverdueAfter);
    const due = this.#fullDueAt();
    if (due !== undefined && now.getTime() - due > overdueAfter) {
      alerts.failing("backup-overdue", this.#identity, { now: true });
    } else {
      alerts.resolved("backup-overdue", this.#identity);
    }
  }

  /**
   * Since when the oldest complete segment waits to be listed. One received at a time still to come waits from now: once
   * the clock was set back, an engine may go on giving the latest time it gave before (docs/adr/0013), and the alert
   * would wait for the clock to catch up.
   */
  #oldestPending(now: Date): number | undefined {
    let oldest: number | undefined;
    for (const [sequence, received] of this.#pendingSince) {
      if (received > now) this.#pendingSince.set(sequence, now);
      const since = Math.min(received.getTime(), now.getTime());
      oldest = Math.min(oldest ?? since, since);
    }
    return oldest;
  }

  /**
   * Since when a full backup is due, from what survives a restart: the end of the latest full backup and the
   * schedule, or the moment the agent first saw one due (a break, a request, a new database), whichever is earlier.
   * Whatever holds the backup back counts, a backup that fails or kills the agent, a lineage that ends, a wait for the
   * log.
   */
  #fullDueAt(): number | undefined {
    let latest: number | undefined;
    for (const chain of this.#chains) {
      for (const backup of chain.log?.index?.backups ?? []) {
        if (backup.kind === "full") latest = Math.max(latest ?? 0, backup.times.end.getTime());
      }
    }
    const recorded = this.#record.latestBackup?.bounds;
    if (recorded?.kind === "full") latest = Math.max(latest ?? 0, recorded.times.end.getTime());
    const bySchedule = latest === undefined ? undefined : latest + this.#context.settings.schedule.fullEvery;
    const seen = this.#record.fullDueSince?.getTime();
    if (bySchedule === undefined) return seen;
    return seen === undefined ? bySchedule : Math.min(seen, bySchedule);
  }

  /**
   * Reads how much log the database holds for the agent, on its own rhythm, out of the tick loop: a database that does
   * not answer holds back neither the index parts nor the uploads.
   */
  async #retentionLoop(): Promise<void> {
    const stopped = new Promise<void>((resolve) => {
      this.#stop.signal.addEventListener("abort", () => {
        resolve();
      });
    });
    while (!this.#isStopped()) {
      // A probe that hangs does not hold back the stop.
      await Promise.race([this.#checkRetention(), stopped]);
      await sleep(this.#context.timing.retentionCheck, this.#stop.signal);
    }
  }

  /** The database dropped log: the chain is broken, and the capture loop recovers before it captures again. */
  #lost(): void {
    // The full backup that starts the next chain waits for the new capture's first segment: started before the
    // database holds log for the agent again, it would miss the log from its own start.
    this.#capturedSinceLoss = false;
    this.#awaitingAfterBreak = true;
    this.#lossPending = true;
    this.#interrupted("log-lost");
    // A capture still running, as when a kill interrupted the recovery, stops.
    void this.#capture?.stop();
  }

  /**
   * Clears what the database dropped, once the capture that ran ended and gave what it held: marked in the record
   * first, so that a kill in between leaves the recovery to the next start. The next capture starts from what the
   * database holds now, and the gap leads to a full backup.
   */
  async #recoverLoss(): Promise<void> {
    const { engine, store, timing } = this.#context;
    // The last version of the current segment goes to the chain that breaks: nothing the capture gave is lost.
    this.#uploadPartial(true);
    if (this.#record.recovering !== true) {
      this.#record = { ...this.#record, recovering: true };
      await store.saveRecord(this.#record);
    }
    let failures = 0;
    for (;;) {
      try {
        await engine.clearLostLog(this.#access);
        break;
      } catch (error) {
        failures++;
        this.#log.warn("What the database dropped could not be cleared", { error: errorText(error), failures });
        if (this.#isStopped()) return;
        await sleep(backoff(failures, timing.retryMin, timing.retryMax), this.#stop.signal);
      }
    }
    const { recovering: _, ...rest } = this.#record;
    this.#record = rest;
    await store.saveRecord(this.#record);
    if (this.#lineage !== undefined) this.#lastEnd.delete(this.#lineage);
    this.#fromScratch = true;
    this.#partial = undefined;
    this.#lossPending = false;
  }

  async #checkRetention(): Promise<void> {
    try {
      const retainedBytes = await this.#context.engine.retainedLog(this.#access);
      this.#retainedBytes = retainedBytes;
      if (retainedBytes !== undefined && retainedBytes >= this.#context.timing.retainedLogWarning) {
        this.#context.alerts.failing("log-retained", this.#identity, { now: true });
      } else {
        this.#context.alerts.resolved("log-retained", this.#identity);
      }
    } catch (error) {
      this.#log.warn("The log the database holds could not be checked", { error: errorText(error) });
    }
  }

  /**
   * Forgets the closed chains whose index is gone from the bucket, deleted by the retention: the state keeps a chain
   * until then, so that a reader notices an index deleted by anyone else.
   */
  async #forgetDeletedChains(): Promise<void> {
    const { agent, storage, store } = this.#context;
    const gone = new Set<ChainId>();
    for (const chain of this.#chains) {
      if (!chain.closed) continue;
      try {
        if ((await storage.stat(indexPartKey(agent, this.database, chain.chain, 0))) === undefined)
          gone.add(chain.chain);
      } catch {
        return;
      }
    }
    if (gone.size === 0) return;
    this.#chains = this.#chains.filter((chain) => !gone.has(chain.chain));
    this.#closedThisRun = this.#closedThisRun.filter((index) => !gone.has(index.chain));
    this.#record = { ...this.#record, chains: this.#record.chains.filter((chain) => !gone.has(chain.chain)) };
    await store.saveRecord(this.#record);
    this.#log.info("Forgot chains deleted from the bucket", { count: gone.size });
  }

  async #deleteStaleUploads(): Promise<void> {
    if (!this.#canDelete || this.#partialNames.size === 0) return;
    const { agent, storage, timing } = this.#context;
    const indexes = [
      ...this.#chains.filter((chain) => !chain.closed).flatMap((chain) => chain.log?.index ?? []),
      ...this.#closedThisRun,
    ];
    const stored: string[] = [];
    const done: string[] = [];
    for (const chain of indexes) {
      for (const segment of chain.segments) {
        const named = nameIn(chain.lineage, segment.name);
        if (!segment.complete || !this.#partialNames.has(named)) continue;
        const since = this.#listedSince.get(segment.object.key);
        if (since === undefined || this.#now().getTime() - since.getTime() < timing.staleUploadGrace) continue;
        const prefix = `${logPrefix(agent, this.database, chain.lineage)}${escapeKeyPart(segment.name)}.`;
        for await (const key of storage.list(prefix)) stored.push(key);
        done.push(named);
      }
    }
    const stale = staleUploads(indexes, stored, {
      now: this.#now(),
      grace: timing.staleUploadGrace,
      listedSince: this.#listedSince,
    });
    for (const key of stale) {
      try {
        await storage.delete(key);
      } catch (error) {
        // The storage's refusal of the key's right, not any 403: a clock skewed or a signature refused is not one.
        if (error instanceof AccessDeniedError) {
          this.#canDelete = false;
          this.#log.warn("The storage key cannot delete: stale uploads are left to the bucket's rules");
          return;
        }
        this.#log.warn("A stale upload could not be deleted", { error: errorText(error) });
        return;
      }
    }
    for (const name of done) this.#partialNames.delete(name);
    if (stale.length > 0) this.#log.info("Deleted stale uploads", { count: stale.length });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Backups.

  async #backupLoop(): Promise<void> {
    const { timing } = this.#context;
    let failures = 0;
    while (!this.#isStopped()) {
      if (this.#ending !== undefined) {
        await this.#ending;
        continue;
      }
      // At start, the wait is bounded, for a database that writes nothing: the engine may give no segment for long. A
      // clock set back starts it over.
      const now = this.#now().getTime();
      this.#startedAt = Math.min(this.#startedAt, now);
      const startWaitOver = !this.#awaitingAfterBreak && now - this.#startedAt >= timing.firstSegmentWait;
      if (!this.#capturedSinceLoss && !startWaitOver) {
        await sleep(timing.backupCheck, AbortSignal.any([this.#stop.signal, this.#wakeBackups.signal]));
        continue;
      }
      const decision = this.#decide();
      if (decision === undefined || decision.kind === "none") {
        const wait =
          decision === undefined ? timing.backupCheck : Math.max(0, decision.next.getTime() - this.#now().getTime());
        await sleep(Math.min(wait, timing.backupCheck), AbortSignal.any([this.#stop.signal, this.#wakeBackups.signal]));
        continue;
      }
      if (decision.kind === "full" && this.#record.fullDueSince === undefined) {
        this.#record = { ...this.#record, fullDueSince: this.#now() };
        await this.#context.store.saveRecord(this.#record);
      }
      try {
        this.#log.info("Backup starts", { kind: decision.kind, reason: decision.reason });
        await this.#backup(decision.kind);
        if (decision.kind === "full" && this.#record.fullDueSince !== undefined) {
          const { fullDueSince: _ended, ...rest } = this.#record;
          this.#record = rest;
          await this.#context.store.saveRecord(this.#record);
        }
        failures = 0;
        this.#context.alerts.resolved("backup-failing", this.#identity);
      } catch (error) {
        if (this.#isStopped()) break;
        failures++;
        this.#context.alerts.failing("backup-failing", this.#identity, { error });
        this.#log.warn("The backup failed", { error: errorText(error), failures });
        await sleep(backoff(failures, timing.retryMin * 10, timing.retryMax * 10), this.#stop.signal);
      } finally {
        this.#running = undefined;
      }
    }
  }

  /** What the schedule asks for now; undefined while the agent waits for the database's lineage. */
  #decide():
    | { readonly kind: BackupKind; readonly reason: FullBackupReason | "schedule" | "replay" }
    | { readonly kind: "none"; readonly next: Date }
    | undefined {
    const { engine, settings } = this.#context;
    const lineage = this.#lineage;
    const current = lineage === undefined ? undefined : this.#encryptingChain(lineage);
    if (current === undefined) {
      return { kind: "full", reason: this.#chains.length === 0 ? "no-chain" : "lineage" };
    }
    if (current.backups === 0) {
      return { kind: "full", reason: "unusable-backup" };
    }
    const index = current.log?.index;
    if (index === undefined || index.backups.length < current.backups) {
      // The index does not list the latest backup yet: the schedule reads it once its part is stored.
      return undefined;
    }
    const requested =
      settings.fullBackupRequest !== undefined && settings.fullBackupRequest !== this.#record.fullBackupHonoured;
    const decision = nextBackup(
      index,
      {
        engineVersion: this.#record.engineVersion ?? index.engine.version,
        lineage: lineage ?? index.lineage,
        logInterrupted: this.#logInterrupted,
        fullRequested: requested,
        ...(this.#running === undefined ? {} : { running: this.#running }),
      },
      settings.schedule,
      this.#now(),
      { engine },
    );
    if (decision.kind === "running") return undefined;
    if (decision.kind === "incremental") {
      const latest = this.#record.latestBackup;
      if (latest?.chain !== current.chain || latest.number !== current.backups - 1) {
        // The agent does not hold what the next incremental backup builds on.
        return { kind: "full", reason: "unusable-backup" };
      }
    }
    return decision;
  }

  async #put(key: string, content: Uint8Array, place: ObjectPlace): Promise<void> {
    await this.#context.storage.put(key, content, this.#place(place));
  }

  /** A chain for a new full backup: the newest one if its full backup never ended, a new one otherwise. */
  async #chainForFullBackup(): Promise<Chain> {
    const { agent, settings, encryption, masterKey, engine, signingKey } = this.#context;
    const lineage = this.#lineage;
    const reuse = this.#chains.at(-1);
    if (
      reuse !== undefined &&
      !reuse.closed &&
      reuse.backups === 0 &&
      (reuse.log === undefined || reuse.lineage === lineage)
    ) {
      return reuse;
    }
    const keys = await encryption.generateKeyPair();
    const sealed = await sealChainKey(encryption, keys.privateKey, masterKey);
    const id = newChainId(this.#now());
    const previous = this.#chains.at(-1)?.chain;
    const inLineage = lineage === undefined ? undefined : this.#encryptingChain(lineage);
    this.#record = {
      ...this.#record,
      chains: [
        ...this.#record.chains,
        { chain: id, ...(inLineage === undefined || lineage === undefined ? {} : { lineage }), closed: false },
      ],
    };
    await this.#context.store.saveRecord(this.#record);
    await this.#put(sealedKeyKey(agent, settings.id, id), sealed, "sealed-key");
    const header = {
      chainKey: keys.publicKey,
      sealedKey: { size: sealed.length, digest: digestOf(sealed) },
      ...(previous === undefined ? {} : { previousChain: previous }),
      ...(settings.name === undefined ? {} : { databaseName: settings.name }),
      ...(settings.platform === undefined ? {} : { platform: settings.platform }),
    };
    const chain: Chain = {
      chain: id,
      lineage: inLineage === undefined ? undefined : lineage,
      key: keys.publicKey,
      log: undefined,
      header,
      backups: 0,
      listFrom: undefined,
      closeAt: undefined,
      listedEnd: undefined,
      awaiting: [],
      tails: new Map(),
      closed: false,
      parts: 0,
    };
    this.#chains.push(chain);
    if (inLineage !== undefined && lineage !== undefined) {
      // A chain that follows an open one in the same lineage: its first part now, so that the log takes its key.
      const version = this.#record.engineVersion ?? inLineage.log?.index?.engine.version ?? "";
      chain.log = ChainLog.start(
        { agent, database: settings.id, chain: id },
        { ...header, engine: { name: engine.name, version }, lineage },
        signingKey,
        this.#sink,
      );
      await chain.log.flush(this.#now(), { force: true });
      this.#log.info("Chain started", { chain: id });
    }
    return chain;
  }

  async #backup(kind: BackupKind): Promise<void> {
    const { agent, settings, engine, encryption, storage } = this.#context;
    const latest = this.#record.latestBackup;
    let chain: Chain;
    let previous: BackupBounds | undefined;
    if (kind === "full") {
      chain = await this.#chainForFullBackup();
    } else {
      const current = this.#lineage === undefined ? undefined : this.#encryptingChain(this.#lineage);
      if (current === undefined || latest === undefined) {
        throw new Error("No chain to add an incremental backup to.");
      }
      chain = current;
      previous = latest.bounds;
    }
    const number = kind === "full" ? 0 : chain.backups;
    this.#running = kind;
    const interruptions = this.#interruptions;
    const backup = engine.backup(this.#access, kind, previous);
    backup.bounds.catch(() => undefined);
    // What is sent is counted, so that an upload that fails for its size sizes the next one's parts. A stop of the agent
    // errors the stream: the storage abandons the upload, and the cancellation stops the engine's tool.
    let sent = 0;
    const stop = this.#stop.signal;
    const counted = (await encryption.encrypt(backup.content, [chain.key])).pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        start(controller) {
          const halt = (): void => {
            controller.error(new Error("The agent stops: the backup is taken again later."));
          };
          if (stop.aborted) halt();
          else stop.addEventListener("abort", halt, { once: true });
        },
        transform(chunk, controller) {
          sent += chunk.byteLength;
          controller.enqueue(chunk);
        },
      }),
    );
    const { stream, measure } = measuredStream(counted);
    const expected = this.#record.fullBackupBytes;
    try {
      await storage.put(backupKey(agent, settings.id, chain.chain, number), stream, {
        ...this.#place("backup"),
        // Twice the latest full backup: room for the database to grow; the adapter adds its own margin.
        ...(expected === undefined ? {} : { expectedBytes: expected * 2 }),
      });
    } catch (error) {
      if (kind === "full" && sent > (expected ?? 0)) {
        this.#record = { ...this.#record, fullBackupBytes: sent };
        await this.#context.store.saveRecord(this.#record);
      }
      throw error;
    }
    const { size, digest } = await measure;
    const bounds = await backup.bounds;
    this.#lastUpload = this.#now();
    const entries: IndexEntry[] = [
      {
        place: "backup",
        number,
        kind,
        form: backup.form,
        start: bounds.start,
        end: bounds.end,
        times: bounds.times,
        size,
        digest,
        encryptedWith: chain.chain,
      },
    ];
    if (bounds.basis !== undefined) {
      const { stream: basis, measure: basisMeasure } = measuredStream(
        await encryption.encrypt(streamOf(bounds.basis), [chain.key]),
      );
      await storage.put(basisKey(agent, settings.id, chain.chain, number), basis, this.#place("basis"));
      const measured = await basisMeasure;
      entries.push({
        place: "basis",
        number,
        size: measured.size,
        digest: measured.digest,
        encryptedWith: chain.chain,
      });
    }
    if (chain.log === undefined) {
      // The first chain of a lineage: its first part, with the backup.
      const header = chain.header;
      if (header === undefined) throw new Error("The chain has no header.");
      chain.lineage = bounds.lineage;
      chain.log = ChainLog.start(
        { agent, database: settings.id, chain: chain.chain },
        { ...header, engine: { name: engine.name, version: bounds.engineVersion }, lineage: bounds.lineage },
        this.#context.signingKey,
        this.#sink,
      );
      this.#record = {
        ...this.#record,
        chains: this.#record.chains.map((item) =>
          item.chain === chain.chain ? { ...item, lineage: bounds.lineage } : item,
        ),
      };
      await this.#context.store.saveRecord(this.#record);
      for (const entry of entries) void chain.log.add(entry).catch(() => undefined);
      await chain.log.flush(this.#now(), { force: true });
      this.#log.info("Chain started", { chain: chain.chain });
      this.#lineage ??= bounds.lineage;
    } else {
      if (chain.lineage !== bounds.lineage) {
        // The database left the lineage while the backup ran: the backup does not belong to the chain, which stays
        // open. The capture may still give the end of its lineage, and closes it once it gave all of it. No backup
        // starts before the capture gives a segment again, or ends the lineage.
        this.#log.warn("The backup ended in another lineage than its chain: discarded");
        this.#capturedSinceLoss = false;
        this.#awaitingAfterBreak = true;
        return;
      }
      for (const entry of entries) void chain.log.add(entry).catch(() => undefined);
    }
    chain.backups = number + 1;
    if (kind === "full") {
      chain.listFrom = bounds.start;
      this.#listAwaiting(chain, bounds.start);
      // The older chains of the lineage close once they list the log up to the end of this backup.
      for (const older of this.#chains) {
        if (older === chain || older.closed || older.log === undefined || older.lineage !== bounds.lineage) continue;
        older.closeAt = bounds.end;
        if (older.listedEnd !== undefined && engine.compare(older.listedEnd, bounds.end) >= 0) {
          void this.#close(older);
        }
      }
      // The older lineages' chains are closed already; segments held for this lineage go now, all queued before any
      // wait: a segment the capture gives, or a version of the current one, meanwhile goes after them, so that the
      // chain lists its log in the order received.
      const held = this.#held;
      this.#held = [];
      const unneeded: OutboxSegment[] = [];
      for (const segment of held) {
        if (segment.lineage !== bounds.lineage) {
          this.#held.push(segment);
        } else if (engine.compare(segment.end, bounds.start) > 0) {
          this.#enqueue({ segment, complete: true });
        } else {
          this.#pendingSince.delete(segment.sequence);
          unneeded.push(segment);
        }
      }
      for (const segment of unneeded) await this.#context.store.forget(segment);
      if (interruptions === this.#interruptions) {
        this.#logInterrupted = false;
        this.#context.alerts.resolved("log-gap", this.#identity);
        this.#context.alerts.resolved("log-lost", this.#identity);
      }
    }
    const requested = this.#context.settings.fullBackupRequest;
    this.#record = {
      ...this.#record,
      engineVersion: bounds.engineVersion,
      latestBackup: { chain: chain.chain, number, bounds },
      ...(kind === "full" ? { fullBackupBytes: size } : {}),
      ...(kind === "full" && requested !== undefined ? { fullBackupHonoured: requested } : {}),
    };
    await this.#context.store.saveRecord(this.#record);
    this.#log.info("Backup done", { kind, chain: chain.chain, number, bytes: size });
  }

  /**
   * Lists what a chain kept aside while its full backup ran: the log after the backup's start. A current segment
   * uploaded in pieces is listed whole or not at all: its last whole upload and the pieces after it, when the last of
   * them ends after the start (docs/adr/0062).
   */
  #listAwaiting(chain: Chain, start: LogPosition): void {
    const { engine } = this.#context;
    const log = chain.log;
    if (log === undefined) return;
    const awaiting = chain.awaiting;
    chain.awaiting = [];
    // Each upload of a current segment with the group it belongs to: a whole upload starts one, a piece extends it.
    const groups: number[] = [];
    const ends: LogPosition[] = [];
    const open = new Map<string, number>();
    for (const { entry, end } of awaiting) {
      if (entry.place !== "current-segment") {
        if (entry.place === "segment") open.delete(entry.name);
        groups.push(-1);
        continue;
      }
      let group = entry.from === undefined ? undefined : open.get(entry.name);
      if (group === undefined) {
        group = ends.length;
        ends.push(end);
        open.set(entry.name, group);
      } else {
        ends[group] = end;
      }
      groups.push(group);
    }
    chain.tails.clear();
    awaiting.forEach(({ entry, end }, position) => {
      const group = groups[position] ?? -1;
      if (engine.compare(group === -1 ? end : (ends[group] ?? end), start) <= 0) return;
      void log.add(entry).catch(() => undefined);
      if (entry.place === "current-segment") {
        chain.tails.set(entry.name, { end: entry.end, key: entry.encryptedWith });
      } else if (entry.place === "segment") {
        chain.tails.delete(entry.name);
      }
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Abandonment, stop and state.

  async #abandon(): Promise<void> {
    const { engine, timing } = this.#context;
    // What was received before is listed, then the chains close: a closed index tells that nothing more comes.
    for (const segment of await this.#context.store.kept()) this.#requeue(segment);
    await this.#listing;
    if (this.#isStopped()) return;
    for (const chain of this.#chains) {
      if (!chain.closed && chain.log !== undefined) await this.#close(chain);
    }
    // Released only once every chain is closed durably: a gesture waits for it, and reads a closed index then.
    if (this.#isStopped() || this.#chains.some((chain) => !chain.closed && chain.log !== undefined)) return;
    if (this.#record.released !== true) {
      let failures = 0;
      for (;;) {
        try {
          await engine.release(this.#access);
          this.#context.alerts.resolved("release-failing", this.#identity);
          break;
        } catch (error) {
          failures++;
          this.#context.alerts.failing("release-failing", this.#identity, { error });
          this.#log.warn("The database could not be released", { error: errorText(error) });
          await sleep(backoff(failures, timing.retryMin, timing.retryMax), this.#stop.signal);
          if (this.#isStopped()) return;
        }
      }
      this.#record = { ...this.#record, released: true };
      await this.#context.store.saveRecord(this.#record);
      this.#log.info("Database released: it holds no log for the agent");
    }
  }

  /** Lists what was received and writes the waiting entries in a last part, as the agent stops. */
  async #drain(): Promise<void> {
    await this.#listing;
    for (const chain of this.#chains) {
      if (chain.log !== undefined && !chain.closed && chain.log.pending) {
        try {
          await chain.log.flush(this.#now());
        } catch (error) {
          this.#log.warn("The last index part could not be stored", { chain: chain.chain, error: errorText(error) });
        }
      }
    }
    this.#finished = true;
    await Promise.all(this.#settling);
  }

  /** What the state reports of the database: its chains with their stored parts, and how far behind it is. */
  state(): DatabaseState {
    const now = this.#now();
    const oldest = this.#oldestPending(now);
    return {
      database: this.database,
      chains: this.#chains
        .map((chain) => ({ chain: chain.chain, parts: chain.log?.parts ?? chain.parts }))
        .filter((chain) => chain.parts > 0),
      ...(this.#lastUpload === undefined ? {} : { lastUpload: this.#lastUpload }),
      ...(this.#started
        ? { uploadLagSeconds: oldest === undefined ? 0 : Math.floor((now.getTime() - oldest) / 1000) }
        : {}),
      ...(this.#retainedBytes === undefined ? {} : { retainedLogBytes: this.#retainedBytes }),
      // Abandoned, released and its chains closed: the procedure that abandoned the database waits for it.
      ...(this.#context.settings.abandoned && this.#record.released === true ? { released: true as const } : {}),
    };
  }
}

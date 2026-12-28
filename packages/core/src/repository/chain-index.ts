// The signed index of a chain (docs/adr/0008-repository-format.md): for each object of the chain, its digest, its
// size, the chain key that encrypts it and its place in the chain. The agent writes it as a sequence of parts, each
// signed and holding the digest of the one before, so that it adds to the index without rewriting it: a part lists
// what was uploaded since the previous one. The index of a chain is what its parts give once read in order.

import { parsePublicKey, type PublicKey } from "../encryption/keys.js";
import {
  type BackupForm,
  type BackupKind,
  changeTimes,
  type ChangeTimes,
  lineage as asLineage,
  type Lineage,
  logPosition,
  type LogPosition,
} from "../seams/engine.js";
import type { TimeRange } from "../seams/values.js";
import type { SigningKey, VerifyingKey } from "../trust/signing-keys.js";
import { type Digest, digestOf, parseDigest } from "./digest.js";
import { RepositoryError } from "./errors.js";
import {
  type AgentId,
  backupKey,
  basisKey,
  chainId,
  type ChainId,
  currentSegmentKey,
  databaseId,
  type DatabaseId,
  agentId as parseAgentId,
  indexPartKey,
  sealedKeyKey,
  segmentKey,
} from "./layout.js";
import { Fields, writeChangeTimes, writeTime, writeTimeRange } from "./schema.js";
import { readSignedDocument, writeSignedDocument } from "./signed-document.js";

/** An object of the repository as a verified document records it. */
export interface ObjectRecord {
  readonly key: string;
  readonly size: number;
  readonly digest: Digest;
}

/** An object of a chain, encrypted with the key of a chain: its own, or a later one for the log (section 7). */
export interface ListedObject extends ObjectRecord {
  readonly encryptedWith: ChainId;
  /**
   * When the index part that first listed it was written, by the agent's clock: the agent stores an object before it
   * lists it, so the object was created by then, give or take the gap between the agent's clock and the storage's.
   * Absent where no part was read, as in chains built by hand for tests.
   */
  readonly listed?: Date;
}

/** What a chain records once, in the first part of its index. */
export interface ChainHeader {
  /** The engine's neutral name and the version of the database, which a backup is restored with. */
  readonly engine: { readonly name: string; readonly version: string };
  /** The lineage of the chain's backups and segments: a chain never spans two. */
  readonly lineage: Lineage;
  /** The public key of the chain, which encrypts its backups and the log uploaded while the chain is the latest. */
  readonly chainKey: PublicKey;
  /** The size and digest of the chain's private key sealed to the master key, stored under `key`. */
  readonly sealedKey: { readonly size: number; readonly digest: Digest };
  /** The chain of the same database that this one follows, if any. */
  readonly previousChain?: ChainId;
  /** The database's name, as the person knows it. */
  readonly databaseName?: string;
  /** The platform that runs the database and its identifier there, opaque, so that a database can change platform. */
  readonly platform?: { readonly name: string; readonly id: string };
}

/** The size, digest and chain key of an uploaded object. */
export interface UploadedObject {
  readonly size: number;
  readonly digest: Digest;
  readonly encryptedWith: ChainId;
}

/** A backup of the chain: number 0 is the full one, the next ones are incremental, in order. */
export interface BackupEntry extends UploadedObject {
  readonly place: "backup";
  readonly number: number;
  readonly kind: BackupKind;
  readonly form: BackupForm;
  readonly start: LogPosition;
  readonly end: LogPosition;
  readonly times: TimeRange;
}

/** The basis of a backup, what the next incremental backup builds on (the engine's `BackupBounds.basis`). */
export interface BasisEntry extends UploadedObject {
  readonly place: "basis";
  readonly number: number;
}

/** A complete segment of the log, of the chain's lineage. */
export interface SegmentEntry extends UploadedObject {
  readonly place: "segment";
  readonly name: string;
  readonly start: LogPosition;
  readonly end: LogPosition;
  readonly received: TimeRange;
  readonly changes?: ChangeTimes;
}

/**
 * An upload of the current segment, numbered by the agent in increasing order. Whole, it holds the segment from its
 * start and replaces the uploads of the same segment listed before it. A piece (`from`) holds only what follows the
 * upload listed before it, which ends at `from`, under the same key (docs/adr/0060). A complete segment of the same
 * name replaces them all.
 */
export interface CurrentSegmentEntry extends UploadedObject {
  readonly place: "current-segment";
  readonly name: string;
  readonly upload: number;
  /** Where the piece starts, for a piece: the end of the upload listed before it. */
  readonly from?: LogPosition;
  readonly start: LogPosition;
  readonly end: LogPosition;
  readonly received: TimeRange;
  readonly changes?: ChangeTimes;
}

/** What an index part adds to the index. */
export type IndexEntry = BackupEntry | BasisEntry | SegmentEntry | CurrentSegmentEntry;

/** A backup of a verified index, with its basis once listed. */
export interface IndexedBackup {
  readonly number: number;
  readonly kind: BackupKind;
  readonly form: BackupForm;
  readonly start: LogPosition;
  readonly end: LogPosition;
  readonly times: TimeRange;
  readonly object: ListedObject;
  readonly basis?: ListedObject;
}

/**
 * The change times of a segment listed again, from those of the version before and those of the new one. A version
 * replaces the one before, but its log is still there: a new version that proves no later `changes.end`, or carries no
 * `changes`, as an engine may give after a restart, keeps the one before's. The restore window never goes back.
 */
function latestChanges(before: ChangeTimes | undefined, given: ChangeTimes | undefined): ChangeTimes | undefined {
  if (before === undefined) return given;
  if (given === undefined) return before;
  const end = before.end.getTime() > given.end.getTime() ? before.end : given.end;
  return changeTimes(end, given.start ?? before.start);
}

/**
 * A segment of a verified index: complete, or the last upload of the current segment. Its change times are the latest
 * that any version of it listed proves.
 */
export interface IndexedSegment {
  readonly name: string;
  readonly start: LogPosition;
  readonly end: LogPosition;
  readonly received: TimeRange;
  readonly changes?: ChangeTimes;
  readonly complete: boolean;
  /** The number of the upload, for the current segment. */
  readonly upload?: number;
  /**
   * For a current segment uploaded in pieces, the uploads before `object`, oldest first: its last whole upload, then
   * the pieces after it. The segment is these objects end to end, then `object` (docs/adr/0060).
   */
  readonly pieces?: readonly ListedObject[];
  /** The segment's object, or for one uploaded in pieces its last piece. */
  readonly object: ListedObject;
}

/** The objects a segment is made of, in order: one, or the uploads of a current segment uploaded in pieces. */
export function segmentObjects<T extends ObjectRecord>(segment: {
  readonly pieces?: readonly T[];
  readonly object: T;
}): readonly T[] {
  return segment.pieces === undefined ? [segment.object] : [...segment.pieces, segment.object];
}

/** The index of a chain, once its parts are verified and read in order. */
export interface ChainIndex extends ChainHeader {
  readonly agent: AgentId;
  readonly database: DatabaseId;
  readonly chain: ChainId;
  /** The sealed private key of the chain, encrypted with the master key. */
  readonly sealedKeyObject: ObjectRecord;
  readonly backups: readonly IndexedBackup[];
  /** The segments in the order they were first listed: the complete ones and the current one. */
  readonly segments: readonly IndexedSegment[];
  /** How many parts the index has. */
  readonly parts: number;
  /** The digest of the last part, which the next one names. */
  readonly head: Digest;
  /** When the last part was written. */
  readonly written: Date;
  /** Whether the agent closed the index: no part can follow. */
  readonly closed: boolean;
}

/** Every object an index lists: the sealed key, the backups and their bases, the segments. */
export function listedObjects(index: ChainIndex): readonly (ObjectRecord | ListedObject)[] {
  return [
    index.sealedKeyObject,
    ...index.backups.flatMap((backup) =>
      backup.basis === undefined ? [backup.object] : [backup.object, backup.basis],
    ),
    ...index.segments.flatMap(segmentObjects),
  ];
}

// The objects of each index by key, built once per index: an index is never changed once read.
const objectsByKey = new WeakMap<ChainIndex, ReadonlyMap<string, ObjectRecord | ListedObject>>();

/** The object of an index under a key, or undefined if the index does not list it. */
export function findListedObject(index: ChainIndex, key: string): ObjectRecord | ListedObject | undefined {
  let objects = objectsByKey.get(index);
  if (objects === undefined) {
    objects = new Map(listedObjects(index).map((object) => [object.key, object]));
    objectsByKey.set(index, objects);
  }
  return objects.get(key);
}

/** The identity of a chain: whose index it is. */
export interface ChainIdentity {
  readonly agent: AgentId;
  readonly database: DatabaseId;
  readonly chain: ChainId;
}

// The rules of an index, applied the same way when the agent writes a part and when a reader reads it, so that the
// agent never writes an index that a reader refuses.
//
// A part is applied in place, its changes recorded so that a part refused halfway is undone: reading or writing an
// index costs what its parts hold, not the size of the index at each part.
class IndexFold {
  readonly #backups: IndexedBackup[] = [];
  readonly #segments = new Map<string, IndexedSegment>();
  #closed = false;
  #undo: (() => void)[] | undefined;
  #partWritten: Date | undefined;

  constructor(
    readonly identity: ChainIdentity,
    readonly header: ChainHeader,
  ) {}

  static from(index: ChainIndex): IndexFold {
    const fold = new IndexFold(index, index);
    fold.#backups.push(...index.backups);
    for (const segment of index.segments) {
      fold.#segments.set(segment.name, segment);
    }
    fold.#closed = index.closed;
    return fold;
  }

  /**
   * Starts a part, written at `written`: what follows can be undone until {@link IndexFold.commit}, and each object it
   * lists records that time.
   */
  begin(written: Date): void {
    this.#undo = [];
    this.#partWritten = written;
  }

  /** Keeps what the part changed. */
  commit(): void {
    this.#undo = undefined;
  }

  /** Undoes what the part changed since {@link IndexFold.begin}. */
  rollback(): void {
    const undo = this.#undo ?? [];
    this.#undo = undefined;
    for (let i = undo.length - 1; i >= 0; i--) {
      undo[i]?.();
    }
  }

  #record(undo: () => void): void {
    this.#undo?.push(undo);
  }

  get closed(): boolean {
    return this.#closed;
  }

  close(): void {
    const was = this.#closed;
    this.#record(() => {
      this.#closed = was;
    });
    this.#closed = true;
  }

  #setSegment(given: IndexedSegment): void {
    const before = this.#segments.get(given.name);
    const changes = latestChanges(before?.changes, given.changes);
    const { changes: _given, ...rest } = given;
    const segment: IndexedSegment = changes === undefined ? rest : { ...rest, changes };
    this.#record(() => {
      if (before === undefined) {
        this.#segments.delete(segment.name);
      } else {
        // The name stays in the map, so it keeps its place in the order of first listing.
        this.#segments.set(segment.name, before);
      }
    });
    this.#segments.set(segment.name, segment);
  }

  #laterKey(entry: UploadedObject, fail: (problem: string) => never): void {
    if (this.header.previousChain !== undefined && entry.encryptedWith === this.header.previousChain) {
      fail("lists an object encrypted with the key of an earlier chain: the log takes the key of a later one");
    }
  }

  #listed(entry: UploadedObject, key: string): ListedObject {
    return {
      key,
      size: entry.size,
      digest: entry.digest,
      encryptedWith: entry.encryptedWith,
      ...(this.#partWritten === undefined ? {} : { listed: this.#partWritten }),
    };
  }

  /** Applies an entry, or calls `fail` with the rule it breaks. */
  apply(entry: IndexEntry, fail: (problem: string) => never): void {
    if (this.#closed) {
      fail("adds to a closed index");
    }
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
      fail("records a size that is not a non-negative integer");
    }
    try {
      this.#apply(entry, fail);
    } catch (error) {
      // The keys refuse an engine text too long once escaped, or a number out of range.
      if (error instanceof RepositoryError) {
        throw error;
      }
      fail("names an object whose key cannot be written");
    }
  }

  #apply(entry: IndexEntry, fail: (problem: string) => never): void {
    const { agent, database, chain } = this.identity;
    switch (entry.place) {
      case "backup": {
        if (entry.number !== this.#backups.length) {
          fail("lists a backup out of order: backups are numbered from 0, one after the other");
        }
        if ((entry.number === 0) !== (entry.kind === "full")) {
          fail("lists a backup of the wrong kind: the first backup of a chain is full, the next ones incremental");
        }
        if (entry.encryptedWith !== chain) {
          fail("lists a backup encrypted with the key of another chain");
        }
        const indexed: IndexedBackup = {
          number: entry.number,
          kind: entry.kind,
          form: entry.form,
          start: entry.start,
          end: entry.end,
          times: entry.times,
          object: this.#listed(entry, backupKey(agent, database, chain, entry.number)),
        };
        this.#record(() => this.#backups.pop());
        this.#backups.push(indexed);
        return;
      }
      case "basis": {
        const backup = this.#backups[entry.number];
        if (backup === undefined || backup.basis !== undefined) {
          fail("lists the basis of a backup the index does not list, or a second basis");
        }
        if (entry.encryptedWith !== chain) {
          fail("lists a basis encrypted with the key of another chain");
        }
        this.#record(() => {
          this.#backups[entry.number] = backup;
        });
        this.#backups[entry.number] = {
          ...backup,
          basis: this.#listed(entry, basisKey(agent, database, chain, entry.number)),
        };
        return;
      }
      case "segment": {
        if (this.#segments.get(entry.name)?.complete === true) {
          fail("lists a complete segment twice");
        }
        this.#laterKey(entry, fail);
        checkChangeTimes(entry, fail);
        this.#setSegment({
          name: entry.name,
          start: entry.start,
          end: entry.end,
          received: entry.received,
          ...(entry.changes === undefined ? {} : { changes: entry.changes }),
          complete: true,
          object: this.#listed(
            entry,
            segmentKey(agent, database, this.header.lineage, entry.name, entry.encryptedWith),
          ),
        });
        return;
      }
      case "current-segment": {
        const listed = this.#segments.get(entry.name);
        if (listed?.complete === true) {
          fail("lists an upload of a segment already complete");
        }
        if (listed?.upload !== undefined && entry.upload <= listed.upload) {
          fail("lists an upload of the current segment that is not newer than the one before");
        }
        this.#laterKey(entry, fail);
        checkChangeTimes(entry, fail);
        let pieces: readonly ListedObject[] | undefined;
        if (entry.from !== undefined) {
          if (listed === undefined) {
            fail("lists a piece of the current segment that follows no upload of it");
          }
          if (entry.from !== listed.end || entry.start !== listed.start) {
            fail("lists a piece of the current segment that does not start where the upload before it ends");
          }
          if (entry.encryptedWith !== listed.object.encryptedWith) {
            fail("lists a piece of the current segment encrypted with another key than the upload before it");
          }
          pieces = [...(listed.pieces ?? []), listed.object];
        }
        this.#setSegment({
          name: entry.name,
          start: entry.start,
          end: entry.end,
          received: entry.received,
          ...(entry.changes === undefined ? {} : { changes: entry.changes }),
          complete: false,
          upload: entry.upload,
          ...(pieces === undefined ? {} : { pieces }),
          object: this.#listed(
            entry,
            currentSegmentKey(agent, database, this.header.lineage, entry.name, entry.encryptedWith, entry.upload),
          ),
        });
        return;
      }
    }
  }

  index(parts: number, head: Digest, written: Date): ChainIndex {
    const { agent, database, chain } = this.identity;
    return {
      ...this.header,
      agent,
      database,
      chain,
      sealedKeyObject: {
        key: sealedKeyKey(agent, database, chain),
        size: this.header.sealedKey.size,
        digest: this.header.sealedKey.digest,
      },
      backups: [...this.#backups],
      segments: [...this.#segments.values()],
      parts,
      head,
      written,
      closed: this.#closed,
    };
  }
}

function writeUploaded(entry: UploadedObject): Record<string, unknown> {
  return { size: entry.size, digest: entry.digest, encryptedWith: entry.encryptedWith };
}

function writeEntry(entry: IndexEntry): Record<string, unknown> {
  switch (entry.place) {
    case "backup":
      return {
        place: entry.place,
        number: entry.number,
        kind: entry.kind,
        form: entry.form,
        start: entry.start,
        end: entry.end,
        times: writeTimeRange(entry.times),
        ...writeUploaded(entry),
      };
    case "basis":
      return { place: entry.place, number: entry.number, ...writeUploaded(entry) };
    case "segment":
    case "current-segment":
      return {
        place: entry.place,
        name: entry.name,
        ...(entry.place === "current-segment" ? { upload: entry.upload } : {}),
        ...(entry.place === "current-segment" && entry.from !== undefined ? { from: entry.from } : {}),
        start: entry.start,
        end: entry.end,
        received: writeTimeRange(entry.received),
        ...(entry.changes === undefined ? {} : { changes: writeChangeTimes(entry.changes) }),
        ...writeUploaded(entry),
      };
  }
}

function writeHeader(header: ChainHeader): Record<string, unknown> {
  return {
    engine: { name: header.engine.name, version: header.engine.version },
    lineage: header.lineage,
    chainKey: parsePublicKey(header.chainKey),
    sealedKey: { size: header.sealedKey.size, digest: header.sealedKey.digest },
    ...(header.previousChain === undefined ? {} : { previousChain: chainId(header.previousChain) }),
    ...(header.databaseName === undefined ? {} : { databaseName: header.databaseName }),
    ...(header.platform === undefined ? {} : { platform: { name: header.platform.name, id: header.platform.id } }),
  };
}

/** Refuses change times whose start, when there is one, is after their end, as the reader does. */
function checkChangeTimes(entry: SegmentEntry | CurrentSegmentEntry, fail: (problem: string) => never): void {
  const changes = entry.changes;
  if (changes?.start !== undefined && changes.start.getTime() > changes.end.getTime()) {
    fail("lists change times that end before they start");
  }
}

function readUploaded(fields: Fields): UploadedObject {
  return {
    size: fields.count("size"),
    digest: fields.parsed("digest", parseDigest),
    encryptedWith: fields.parsed("encryptedWith", chainId),
  };
}

function readEntry(fields: Fields): IndexEntry {
  const place = fields.oneOf("place", ["backup", "basis", "segment", "current-segment"]);
  let entry: IndexEntry;
  switch (place) {
    case "backup":
      entry = {
        place,
        number: fields.count("number"),
        kind: fields.oneOf("kind", ["full", "incremental"]),
        form: fields.oneOf("form", ["physical", "logical"]),
        start: fields.parsed("start", logPosition),
        end: fields.parsed("end", logPosition),
        times: fields.timeRange("times"),
        ...readUploaded(fields),
      };
      break;
    case "basis":
      entry = { place, number: fields.count("number"), ...readUploaded(fields) };
      break;
    case "segment":
    case "current-segment": {
      const name = fields.string("name");
      const upload = place === "current-segment" ? fields.count("upload") : undefined;
      const from =
        place === "current-segment" ? fields.optional("from", (field) => fields.parsed(field, logPosition)) : undefined;
      const start = fields.parsed("start", logPosition);
      const end = fields.parsed("end", logPosition);
      const received = fields.timeRange("received");
      const changes = fields.optional("changes", (field) => fields.changeTimes(field));
      const segment = {
        name,
        start,
        end,
        received,
        ...(changes === undefined ? {} : { changes }),
        ...readUploaded(fields),
      };
      entry =
        upload === undefined
          ? { place: "segment", ...segment }
          : { place: "current-segment", upload, ...(from === undefined ? {} : { from }), ...segment };
      break;
    }
  }
  fields.end();
  return entry;
}

function readHeader(fields: Fields): ChainHeader {
  const engine = fields.object("engine");
  const engineRecord = { name: engine.string("name"), version: engine.string("version") };
  engine.end();
  const sealed = fields.object("sealedKey");
  const sealedKey = { size: sealed.count("size"), digest: sealed.parsed("digest", parseDigest) };
  sealed.end();
  const previousChain = fields.optional("previousChain", (field) => fields.parsed(field, chainId));
  const databaseName = fields.optional("databaseName", (field) => fields.string(field));
  const platform = fields.optional("platform", (field) => {
    const object = fields.object(field);
    const value = { name: object.string("name"), id: object.string("id") };
    object.end();
    return value;
  });
  const header: ChainHeader = {
    engine: engineRecord,
    lineage: fields.parsed("lineage", asLineage),
    chainKey: fields.parsed("chainKey", parsePublicKey),
    sealedKey,
    ...(previousChain === undefined ? {} : { previousChain }),
    ...(databaseName === undefined ? {} : { databaseName }),
    ...(platform === undefined ? {} : { platform }),
  };
  fields.end();
  return header;
}

/** One part of an index, as stored. */
export interface StoredIndexPart {
  readonly key: string;
  readonly bytes: Uint8Array;
}

/** The result of reading the parts of an index. */
export interface IndexReading {
  /** The index of the parts that verified, read in order; undefined if the first part did not. */
  readonly index?: ChainIndex;
  /** Why the reading stopped before the last part, if it did: no part after it is trusted. */
  readonly refusal?: RepositoryError;
}

/**
 * Reads the parts of a chain's index, numbered from 0 and in order, each checked against the agent's verifying key,
 * the place it is stored at and the part before it. The reading stops at the first part refused: the parts before it
 * stay, since each was signed by the agent, and none after it is trusted.
 */
export function readChainIndex(
  parts: readonly StoredIndexPart[],
  identity: ChainIdentity,
  signingKey: VerifyingKey,
): IndexReading {
  return readFrom(undefined, parts, identity, signingKey);
}

/**
 * Continues reading an index from one already verified, with the parts that follow its last one, numbered from
 * `index.parts`: the first must name `index.head`. Gives what {@link readChainIndex} gives on all the parts, without
 * reading again those already verified: the agent resumes with it, and the interface reads only the new parts.
 */
export function continueChainIndex(
  index: ChainIndex,
  parts: readonly StoredIndexPart[],
  signingKey: VerifyingKey,
): IndexReading {
  return readFrom(index, parts, index, signingKey);
}

function readFrom(
  start: ChainIndex | undefined,
  parts: readonly StoredIndexPart[],
  identity: ChainIdentity,
  signingKey: VerifyingKey,
): IndexReading {
  const { agent, database, chain } = identity;
  let fold = start === undefined ? undefined : IndexFold.from(start);
  let count = start?.parts ?? 0;
  let previous = start?.head;
  let written = start?.written;
  const result = (refusal?: RepositoryError): IndexReading => {
    const index =
      fold === undefined || previous === undefined || written === undefined
        ? undefined
        : fold.index(count, previous, written);
    return { ...(index === undefined ? {} : { index }), ...(refusal === undefined ? {} : { refusal }) };
  };
  for (const part of parts) {
    const number = count;
    const expectedKey = indexPartKey(agent, database, chain, number);
    let created: IndexFold | undefined;
    try {
      if (part.key !== expectedKey) {
        throw new RepositoryError("missing-object", expectedKey, "The index part is missing.");
      }
      if (fold?.closed === true) {
        throw new RepositoryError("invalid-document", part.key, "The index part follows a part that closed the index.");
      }
      const fields = readSignedDocument(part.bytes, "index-part", signingKey, part.key);
      if (
        fields.parsed("agent", parseAgentId) !== agent ||
        fields.parsed("database", databaseId) !== database ||
        fields.parsed("chain", chainId) !== chain
      ) {
        fields.fail("agent", "or the database or the chain is not that of the folder holding the part");
      }
      if (fields.count("part") !== number) {
        fields.fail("part", "is not the number of the part's key");
      }
      const named = fields.optional("previous", (field) => fields.parsed(field, parseDigest));
      if (named !== previous) {
        fields.fail("previous", "does not name the digest of the part before");
      }
      const partWritten = fields.time("written");
      const headerFields = fields.optional("header", (field) => fields.object(field));
      let current: IndexFold;
      if (fold === undefined && headerFields !== undefined) {
        created = new IndexFold(identity, readHeader(headerFields));
        current = created;
      } else if (fold !== undefined && headerFields === undefined) {
        current = fold;
      } else {
        return fields.fail("header", "is not in the first part, and only there");
      }
      current.begin(partWritten);
      for (const entryFields of fields.objects("entries")) {
        current.apply(readEntry(entryFields), (problem) => entryFields.fail("place", problem));
      }
      if (fields.boolean("closed")) {
        current.close();
      }
      fields.end();
      current.commit();
      fold = current;
      count = number + 1;
      previous = digestOf(part.bytes);
      written = partWritten;
    } catch (error) {
      if (error instanceof RepositoryError) {
        if (created === undefined) {
          fold?.rollback();
        }
        return result(error);
      }
      throw error;
    }
  }
  return result();
}

/** A part the agent writes, ready to store. The index it gives is {@link ChainIndexWriter.index}. */
export interface WrittenIndexPart extends StoredIndexPart {
  readonly digest: Digest;
}

/**
 * Writes the parts of a chain's index, for the agent. It checks each entry by the rules a reader applies, so that it
 * never writes a part a reader refuses.
 *
 * The parts of one index are written one at a time: the agent serializes them through one queue per index, in which
 * a part is written, then stored, before the next is written. Uploads may run in parallel; each puts its entry in the
 * queue once its object is stored, and the next part lists the entries waiting (at most one part a minute, ADR 0008).
 * A part stored after the one that follows it would leave a gap that readers report as a missing part. Signatures
 * are deterministic, so a part whose upload failed is stored again with the same bytes before anything else.
 */
export class ChainIndexWriter {
  readonly #fold: IndexFold;
  #parts: number;
  #previous: Digest | undefined;
  #written: Date | undefined;
  #index: ChainIndex | undefined;
  readonly #signingKey: SigningKey;

  private constructor(fold: IndexFold, parts: number, previous: Digest | undefined, signingKey: SigningKey) {
    this.#fold = fold;
    this.#parts = parts;
    this.#previous = previous;
    this.#signingKey = signingKey;
  }

  /** Starts the index of a new chain: its first part will carry the header. */
  static start(identity: ChainIdentity, header: ChainHeader, signingKey: SigningKey): ChainIndexWriter {
    return new ChainIndexWriter(new IndexFold(identity, header), 0, undefined, signingKey);
  }

  /** Continues an index read from the repository, as an agent does after a restart. */
  static resume(index: ChainIndex, signingKey: SigningKey): ChainIndexWriter {
    const writer = new ChainIndexWriter(IndexFold.from(index), index.parts, index.head, signingKey);
    writer.#written = index.written;
    return writer;
  }

  /**
   * The index as the parts written so far give it, or undefined before the first part. Built when first asked for
   * after a part, at the cost of the size of the index, then kept until the next part.
   */
  get index(): ChainIndex | undefined {
    if (this.#index === undefined && this.#previous !== undefined && this.#written !== undefined) {
      this.#index = this.#fold.index(this.#parts, this.#previous, this.#written);
    }
    return this.#index;
  }

  /**
   * Writes the next part, with the entries uploaded since the previous one.
   *
   * @param closed Whether this part closes the index: no part can follow it.
   * @throws {RepositoryError} `invalid-document` if an entry breaks a rule of the index, or the index is closed.
   *   Nothing changes then.
   */
  write(entries: readonly IndexEntry[], written: Date, closed = false): WrittenIndexPart {
    const fold = this.#fold;
    const { agent, database, chain } = fold.identity;
    const key = indexPartKey(agent, database, chain, this.#parts);
    if (fold.closed) {
      throw new RepositoryError("invalid-document", key, "No part can follow the one that closed the index.");
    }
    fold.begin(written);
    let bytes: Uint8Array;
    try {
      for (const entry of entries) {
        fold.apply(entry, (problem) => {
          throw new RepositoryError("invalid-document", key, `The entry ${problem}.`);
        });
      }
      if (closed) {
        fold.close();
      }
      bytes = writeSignedDocument(
        "index-part",
        {
          agent,
          database,
          chain,
          part: this.#parts,
          ...(this.#previous === undefined ? {} : { previous: this.#previous }),
          written: writeTime(written),
          ...(this.#parts === 0 ? { header: writeHeader(fold.header) } : {}),
          entries: entries.map(writeEntry),
          closed,
        },
        this.#signingKey,
      );
    } catch (error) {
      fold.rollback();
      throw error;
    }
    fold.commit();
    const digest = digestOf(bytes);
    this.#parts += 1;
    this.#previous = digest;
    this.#written = written;
    this.#index = undefined;
    return { key, bytes, digest };
  }
}

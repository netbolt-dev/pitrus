// Chains of one database as a verification returns them, written by hand for the tests of the computations of the
// core: backups and segments with positions of the fake engine (`<lineage>/<number>`) and times in minutes of the
// tests' day. Nothing is encrypted nor signed: the computations read only what the index records.

import type { PublicKey } from "../encryption/keys.js";
import type { ChainIndex, IndexedBackup, IndexedSegment, ListedObject } from "../repository/chain-index.js";
import { parseDigest } from "../repository/digest.js";
import {
  agentId,
  backupKey,
  basisKey,
  chainId,
  type ChainId,
  currentSegmentKey,
  databaseId,
  sealedKeyKey,
  segmentKey,
} from "../repository/layout.js";
import { lineage as asLineage, type Lineage, logPosition, type LogPosition } from "../seams/engine.js";
import { timeRange } from "../seams/values.js";
import { FakeEngine } from "../testing/fake-engine.js";

export const AGENT = agentId("agent-1");
export const DATABASE = databaseId("orders");
export const LINEAGE = "1";

/** The engine of the tests, which reads version 1. */
export const engine = new FakeEngine({ versions: ["1", "2"] });

/** An instant some minutes after the start of the tests' day. */
export function minute(minutes: number): Date {
  return new Date(Date.UTC(2026, 11, 19, 0, 0, 0) + minutes * 60_000);
}

/** The number of milliseconds in some minutes. */
export function minutes(count: number): number {
  return count * 60_000;
}

/** A position of the fake engine. */
export function position(at: number, lineage = LINEAGE): LogPosition {
  return logPosition(`${lineage}/${String(at).padStart(12, "0")}`);
}

const DIGEST = parseDigest(`sha256:${"ab".repeat(32)}`);
// A text that stands for a public key: the computations never read it.
const PUBLIC_KEY = "age1pq1test" as PublicKey;

// An object listed by a part written at `at`, as the agent lists an object once stored.
function listed(key: string, encryptedWith: ChainId, at: Date): ListedObject {
  return { key, size: 1000, digest: DIGEST, encryptedWith, listed: at };
}

/** What a segment is made with. */
export interface SegmentOptions {
  /** The minutes of the first and the last change it holds, if the engine read them. */
  readonly changes?: readonly [number, number];
  /** The chain whose key encrypts it, the chain's own by default. */
  readonly encryptedWith?: string;
  /** The number of the upload, for the current segment. */
  readonly upload?: number;
  /**
   * For a current segment uploaded in pieces, how many uploads come before its last, numbered just before it: its last
   * whole upload, then the pieces before the last (docs/adr/0060).
   */
  readonly pieces?: number;
  /** Its size as stored, 1000 bytes by default. */
  readonly size?: number;
}

/** Writes the index of a chain, as its parts give it once read. */
export class ChainBuilder {
  readonly chain: ChainId;
  readonly lineage: Lineage;
  readonly #backups: IndexedBackup[] = [];
  readonly #segments: IndexedSegment[] = [];
  #version: string;
  #previous: ChainId | undefined;
  #written = minute(0);
  #closed = false;

  constructor(chain: string, options: { lineage?: string; version?: string; previous?: string } = {}) {
    this.chain = chainId(chain);
    this.lineage = asLineage(options.lineage ?? LINEAGE);
    this.#version = options.version ?? "1";
    this.#previous = options.previous === undefined ? undefined : chainId(options.previous);
  }

  /**
   * Lists the next backup, from position `start` to `end`, taken from minute `from` to minute `to`, with its basis
   * unless told otherwise.
   */
  backup(start: number, end: number, from: number, to: number, options: { basis?: boolean } = {}): this {
    const number = this.#backups.length;
    this.#backups.push({
      number,
      kind: number === 0 ? "full" : "incremental",
      form: "physical",
      start: position(start, this.lineage),
      end: position(end, this.lineage),
      times: timeRange(minute(from), minute(to)),
      object: listed(backupKey(AGENT, DATABASE, this.chain, number), this.chain, minute(to)),
      ...(options.basis === false
        ? {}
        : { basis: listed(basisKey(AGENT, DATABASE, this.chain, number), this.chain, minute(to)) }),
    });
    this.#written = new Date(Math.max(this.#written.getTime(), minute(to).getTime()));
    return this;
  }

  /** Lists a segment from position `start` to `end`, received from minute `from` to minute `to`. */
  segment(start: number, end: number, from: number, to: number, options: SegmentOptions = {}): this {
    const name = `seg-${String(start).padStart(6, "0")}`;
    const encryptedWith = chainId(options.encryptedWith ?? this.chain);
    const key =
      options.upload === undefined
        ? segmentKey(AGENT, DATABASE, this.lineage, name, encryptedWith)
        : currentSegmentKey(AGENT, DATABASE, this.lineage, name, encryptedWith, options.upload);
    this.#segments.push({
      name,
      start: position(start, this.lineage),
      end: position(end, this.lineage),
      received: timeRange(minute(from), minute(to)),
      ...(options.changes === undefined
        ? {}
        : { changes: timeRange(minute(options.changes[0]), minute(options.changes[1])) }),
      complete: options.upload === undefined,
      ...(options.upload === undefined ? {} : { upload: options.upload }),
      ...(options.upload === undefined || options.pieces === undefined
        ? {}
        : {
            pieces: Array.from({ length: options.pieces }, (_, index) =>
              listed(
                currentSegmentKey(
                  AGENT,
                  DATABASE,
                  this.lineage,
                  name,
                  encryptedWith,
                  (options.upload ?? 0) - (options.pieces ?? 0) + index,
                ),
                encryptedWith,
                minute(from),
              ),
            ),
          }),
      object: { ...listed(key, encryptedWith, minute(to)), size: options.size ?? 1000 },
    });
    this.#written = new Date(Math.max(this.#written.getTime(), minute(to).getTime()));
    return this;
  }

  /**
   * Lists segments of `size` positions each from `start` to `end`, one received each `every` minutes from minute
   * `from`. Each proves, by its `changes`, every change made up to the end of its receipt, unless `changes` is false.
   */
  log(
    start: number,
    end: number,
    from: number,
    options: { size?: number; every?: number; changes?: boolean; encryptedWith?: string } = {},
  ): this {
    const size = options.size ?? 10;
    const every = options.every ?? 1;
    let received = from;
    for (let at = start; at < end; at += size) {
      this.segment(at, Math.min(at + size, end), received, received + every, {
        ...(options.changes === false ? {} : { changes: [received, received + every] as const }),
        ...(options.encryptedWith === undefined ? {} : { encryptedWith: options.encryptedWith }),
      });
      received += every;
    }
    return this;
  }

  /** Closes the index: the chain gains no more objects. */
  close(): this {
    this.#closed = true;
    return this;
  }

  build(): ChainIndex {
    return {
      engine: { name: engine.name, version: this.#version },
      lineage: this.lineage,
      chainKey: PUBLIC_KEY,
      sealedKey: { size: 100, digest: DIGEST },
      ...(this.#previous === undefined ? {} : { previousChain: this.#previous }),
      agent: AGENT,
      database: DATABASE,
      chain: this.chain,
      sealedKeyObject: { key: sealedKeyKey(AGENT, DATABASE, this.chain), size: 100, digest: DIGEST },
      backups: [...this.#backups],
      segments: [...this.#segments],
      parts: 1 + this.#backups.length + this.#segments.length,
      head: DIGEST,
      written: this.#written,
      closed: this.#closed,
    };
  }
}

/** The milliseconds of a time range, to compare in tests. */
export function inMinutes(range: { start: Date; end: Date }): [number, number] {
  const base = minute(0).getTime();
  return [(range.start.getTime() - base) / 60_000, (range.end.getTime() - base) / 60_000];
}

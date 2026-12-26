// The index of one chain as the agent writes it (docs/adr/0008, docs/adr/0017): entries wait in a queue until the
// next part, written at most once per interval, except the part that closes the index. Parts are written and stored
// one at a time; a part whose storing failed is stored again, with the same bytes, before any other is written.

import {
  type ChainHeader,
  type ChainId,
  type ChainIdentity,
  type ChainIndex,
  ChainIndexWriter,
  type IndexEntry,
  type Lineage,
  type SigningKey,
  type WrittenIndexPart,
} from "@pitrus/core";

import { intervalPassed } from "./util.js";

/** Where a part goes once written: the bucket, then the agent's own copy. */
export type PartSink = (chain: ChainId, number: number, part: WrittenIndexPart) => Promise<void>;

interface Waiting {
  readonly entry: IndexEntry;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}

/** The index of a chain the agent writes. */
export class ChainLog {
  readonly #writer: ChainIndexWriter;
  readonly #sink: PartSink;
  #waiting: Waiting[] = [];
  #unstored: { part: WrittenIndexPart; number: number; waiters: Waiting[]; closes: boolean; written: Date } | undefined;
  #queue: Promise<void> = Promise.resolve();
  #parts: number;
  #closed: boolean;
  #lastPart: number;

  private constructor(
    readonly chain: ChainId,
    readonly lineage: Lineage,
    readonly header: ChainHeader,
    writer: ChainIndexWriter,
    sink: PartSink,
    parts: number,
    closed: boolean,
    lastPart: number,
  ) {
    this.#writer = writer;
    this.#sink = sink;
    this.#parts = parts;
    this.#closed = closed;
    this.#lastPart = lastPart;
  }

  /** A new chain's index: nothing is stored until the first part. */
  static start(identity: ChainIdentity, header: ChainHeader, signingKey: SigningKey, sink: PartSink): ChainLog {
    return new ChainLog(
      identity.chain,
      header.lineage,
      header,
      ChainIndexWriter.start(identity, header, signingKey),
      sink,
      0,
      false,
      0,
    );
  }

  /** An index read back from its parts, as after a restart. */
  static resume(index: ChainIndex, signingKey: SigningKey, sink: PartSink): ChainLog {
    return new ChainLog(
      index.chain,
      index.lineage,
      index,
      ChainIndexWriter.resume(index, signingKey),
      sink,
      index.parts,
      index.closed,
      index.written.getTime(),
    );
  }

  /** How many parts are stored. */
  get parts(): number {
    return this.#parts;
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Whether entries wait for a part. */
  get pending(): boolean {
    return this.#waiting.length > 0 || this.#unstored !== undefined;
  }

  /**
   * The index as its stored parts give it, with the entries of a part whose storing failed. Built at the cost of
   * the size of the index once per part: read it rarely.
   */
  get index(): ChainIndex | undefined {
    return this.#writer.index;
  }

  /** Whether a part is due at this time: entries wait, and the interval since the previous part has passed. */
  due(now: Date, interval: number): boolean {
    return this.pending && intervalPassed(interval, this.#lastPart, now.getTime());
  }

  /** Queues an entry for the next part; settles once a part that lists it is stored. */
  add(entry: IndexEntry): Promise<void> {
    if (this.#closed) {
      return Promise.reject(new Error("The index of the chain is closed."));
    }
    return new Promise((resolve, reject) => {
      this.#waiting.push({ entry, resolve, reject });
    });
  }

  /**
   * Writes the waiting entries in a part and stores it. With `close`, the part closes the index; with `force`, a
   * part is written even without entries, as the first part of a chain is.
   */
  flush(now: Date, options: { readonly close?: boolean; readonly force?: boolean } = {}): Promise<void> {
    const run = this.#queue.then(() => this.#flush(now, options));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #flush(now: Date, options: { readonly close?: boolean; readonly force?: boolean }): Promise<void> {
    if (this.#unstored !== undefined) {
      await this.#store();
    }
    if (this.#closed) {
      return;
    }
    if (this.#waiting.length === 0 && options.close !== true && options.force !== true) {
      return;
    }
    const batch = this.#waiting;
    this.#waiting = [];
    let part: WrittenIndexPart;
    try {
      part = this.#writer.write(
        batch.map((waiting) => waiting.entry),
        now,
        options.close === true,
      );
    } catch (error) {
      // An entry breaks a rule of the index: a fault of the agent, reported to whoever waits for it.
      for (const waiting of batch) waiting.reject(error);
      throw error;
    }
    this.#unstored = { part, number: this.#parts, waiters: batch, closes: options.close === true, written: now };
    await this.#store();
  }

  async #store(): Promise<void> {
    const unstored = this.#unstored;
    if (unstored === undefined) {
      return;
    }
    await this.#sink(this.chain, unstored.number, unstored.part);
    this.#unstored = undefined;
    this.#parts = unstored.number + 1;
    this.#lastPart = unstored.written.getTime();
    if (unstored.closes) {
      this.#closed = true;
    }
    for (const waiting of unstored.waiters) waiting.resolve();
  }

  /** Rejects the entries that wait, as when the agent stops. */
  abandon(error: Error): void {
    const waiting = [...this.#waiting, ...(this.#unstored?.waiters ?? [])];
    this.#waiting = [];
    for (const item of waiting) item.reject(error);
  }
}

// Reading the chains of one database as the computations of the core need them (docs/adr/0010-restore-window-
// schedule-and-retention.md): which chains and objects can be used, the stretches of log that follow one another
// without a gap, and up to when such a stretch holds every change. The chains come from a verification of the
// repository; positions and lineages stay opaque, ordered by the engine alone.

import {
  type ChainIndex,
  type IndexedBackup,
  type IndexedSegment,
  type ListedObject,
  segmentObjects,
} from "../repository/chain-index.js";
import type { ChainId, DatabaseId } from "../repository/layout.js";
import type { Engine, LogPosition } from "../seams/engine.js";

/** What every computation on the chains of a database is given. */
export interface ChainReadingOptions {
  /** The engine of the database, which orders positions and says whether a chain's version is supported. */
  readonly engine: Engine;
  /**
   * The keys of objects that cannot be used although an index lists them: those the verification found missing or
   * different from their index, or whose chain's sealed key does not open. A chain whose sealed key is among them is
   * unusable, and so is every object encrypted with its key.
   */
  readonly unusable?: ReadonlySet<string>;
}

/**
 * The chains of one database a computation may use, and which of their objects. A chain is usable when the engine
 * reads it (same engine, supported version) and its sealed key is usable; an object, when it is usable itself and the
 * chain whose key encrypts it is usable.
 */
export class UsableChains {
  readonly #chains = new Map<ChainId, ChainIndex>();
  readonly #unusable: ReadonlySet<string>;

  /**
   * @throws If the chains are not all of one database.
   */
  constructor(chains: readonly ChainIndex[], options: ChainReadingOptions) {
    this.#unusable = options.unusable ?? new Set();
    const database: DatabaseId | undefined = chains[0]?.database;
    for (const index of chains) {
      if (index.database !== database) {
        throw new Error("The chains given are not all of one database.");
      }
      if (
        index.engine.name === options.engine.name &&
        options.engine.supports(index.engine.version) &&
        !this.#unusable.has(index.sealedKeyObject.key)
      ) {
        this.#chains.set(index.chain, index);
      }
    }
  }

  /** The usable chain of that identifier, if any. */
  chain(chain: ChainId): ChainIndex | undefined {
    return this.#chains.get(chain);
  }

  /** Whether an object can be used: its bytes are as listed, and the chain whose key encrypts it is usable. */
  object(object: ListedObject): boolean {
    return !this.#unusable.has(object.key) && this.#chains.has(object.encryptedWith);
  }

  /** Whether a segment can be used: every object it is made of can (`segmentObjects`). */
  segment(segment: IndexedSegment): boolean {
    return segmentObjects(segment).every((object) => this.object(object));
  }

  /**
   * The backups of a chain that a restore can start from: the longest run from the full backup whose objects are all
   * usable, since each incremental backup needs every backup before it.
   */
  backups(index: ChainIndex): readonly IndexedBackup[] {
    if (!this.#chains.has(index.chain)) {
      return [];
    }
    const usable: IndexedBackup[] = [];
    for (const backup of index.backups) {
      if (!this.object(backup.object)) {
        break;
      }
      usable.push(backup);
    }
    return usable;
  }
}

/**
 * The segments of a chain in log order. The agent lists them in that order; they are sorted by the engine only if
 * they are not, so that the usual case costs one comparison per segment.
 */
export function segmentsInOrder(index: ChainIndex, engine: Engine): readonly IndexedSegment[] {
  const segments = index.segments;
  for (let i = 1; i < segments.length; i++) {
    const previous = segments[i - 1];
    const segment = segments[i];
    if (previous !== undefined && segment !== undefined && engine.compare(previous.start, segment.start) > 0) {
      return [...segments].sort((a, b) => engine.compare(a.start, b.start));
    }
  }
  return segments;
}

/**
 * The stretches of a chain's log that follow one another without a gap (glossary: broken chain), each in log order
 * and made of usable segments only. A segment that is missing, unusable or that does not continue the one before
 * ends a stretch.
 */
export function logRuns(
  index: ChainIndex,
  usable: UsableChains,
  engine: Engine,
): readonly (readonly IndexedSegment[])[] {
  const runs: IndexedSegment[][] = [];
  let run: IndexedSegment[] = [];
  for (const segment of segmentsInOrder(index, engine)) {
    if (!usable.segment(segment)) {
      if (run.length > 0) {
        runs.push(run);
      }
      run = [];
      continue;
    }
    const last = run.at(-1);
    if (last !== undefined && !engine.continues(last.end, segment.start)) {
      runs.push(run);
      run = [];
    }
    run.push(segment);
  }
  if (run.length > 0) {
    runs.push(run);
  }
  return runs;
}

/** Whether a stretch of log holds every position from `start` to `end`. */
export function runHolds(
  run: readonly IndexedSegment[],
  start: LogPosition,
  end: LogPosition,
  engine: Engine,
): boolean {
  const first = run[0];
  const last = run.at(-1);
  return (
    first !== undefined &&
    last !== undefined &&
    engine.compare(first.start, start) <= 0 &&
    engine.compare(start, end) <= 0 &&
    engine.compare(end, last.end) <= 0
  );
}

/** The position in a stretch of log of the first segment that holds what comes at or after `position`. */
export function segmentHolding(run: readonly IndexedSegment[], position: LogPosition, engine: Engine): number {
  const found = run.findIndex((segment) => engine.compare(segment.end, position) > 0);
  return found === -1 ? run.length : found;
}

/**
 * Up to which instant, in milliseconds, a stretch of log holds every change made, the log being held without a gap
 * from the stretch's start (docs/adr/0010, "The restore window"): the greatest `changes.end` of its segments, since
 * every change made before that instant is in the log up to the end of its segment, and so up to any later one; a
 * mark that goes back, after a clock set back between captures, takes nothing away. The engine sets it on
 * the database's own clock, from the database's position and time it records with the segment. Without it, nothing is
 * proven, whatever the times of receipt: minus infinity. The instant itself is not proven, hence one millisecond less.
 */
export function heldUntil(run: readonly IndexedSegment[]): number {
  let held = Number.NEGATIVE_INFINITY;
  for (const segment of run) {
    if (segment.changes !== undefined) {
      held = Math.max(held, segment.changes.end.getTime() - 1);
    }
  }
  return held;
}

/**
 * When a chain started, in milliseconds, which breaks ties between chains that `previousChain` does not order: the
 * start of its full backup, or, before the full backup is listed, the first receipt of its log, or the writing of its
 * index.
 */
export function chainStart(index: ChainIndex): number {
  const full = index.backups[0];
  if (full !== undefined) {
    return full.times.start.getTime();
  }
  let start = index.written.getTime();
  for (const segment of index.segments) {
    start = Math.min(start, segment.received.start.getTime());
  }
  return start;
}

/**
 * The chains of a database from the oldest to the newest, in the order the agent started them: each after the chain
 * its index names as `previousChain`. The agent's clock only breaks ties: between chains that follow no chain given,
 * or several chains that follow the same one. A chain caught in a loop of `previousChain` comes last.
 */
export function chainsInOrder(chains: readonly ChainIndex[]): readonly ChainIndex[] {
  const byStart = (a: ChainIndex, b: ChainIndex) => chainStart(a) - chainStart(b) || (a.chain < b.chain ? -1 : 1);
  const present = new Set(chains.map((index) => index.chain));
  const followers = new Map<ChainId, ChainIndex[]>();
  const roots: ChainIndex[] = [];
  for (const index of chains) {
    const previous = index.previousChain;
    if (previous === undefined || !present.has(previous) || previous === index.chain) {
      roots.push(index);
    } else {
      followers.set(previous, [...(followers.get(previous) ?? []), index]);
    }
  }
  const ordered: ChainIndex[] = [];
  const placed = new Set<ChainId>();
  const stack = roots.sort(byStart).reverse();
  for (let index = stack.pop(); index !== undefined; index = stack.pop()) {
    if (placed.has(index.chain)) {
      continue;
    }
    placed.add(index.chain);
    ordered.push(index);
    stack.push(...(followers.get(index.chain) ?? []).sort(byStart).reverse());
  }
  ordered.push(...chains.filter((index) => !placed.has(index.chain)).sort(byStart));
  return ordered;
}

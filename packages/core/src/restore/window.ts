// The restore window of a database and what a restore to one instant reads (docs/adr/0010-restore-window-schedule-
// and-retention.md): computed without side effects from the chains a verification accepted, so that the interface
// never offers a minute that cannot be restored, and the restore job downloads only what it needs and receives only
// the chain keys it needs (docs/adr/0007).

import {
  type ChainReadingOptions,
  chainsInOrder,
  heldUntil,
  logRuns,
  runHolds,
  segmentHolding,
  segmentsInOrder,
  UsableChains,
} from "../backup/log.js";
import type { PublicKey } from "../encryption/keys.js";
import {
  type ChainIndex,
  type IndexedBackup,
  type IndexedSegment,
  type ObjectRecord,
  segmentObjects,
} from "../repository/chain-index.js";
import type { ChainId } from "../repository/layout.js";
import { timeRange, type TimeRange } from "../seams/values.js";

/** What the restore window is computed with. */
export interface WindowOptions extends ChainReadingOptions {
  /**
   * The current time: the window never reaches past it, even when the database's clock runs ahead of the caller's.
   * The core never reads the clock.
   */
  readonly now: Date;
}

/** The time range a chain restores to. */
export interface ChainWindow {
  readonly chain: ChainId;
  readonly range: TimeRange;
}

/** The time ranges a database can be restored to. */
export interface RestoreWindow {
  /** Sorted, apart from one another: an instant between two ranges cannot be restored. Empty when none can. */
  readonly ranges: readonly TimeRange[];
  /** The range of each chain that restores to any instant, from the oldest chain to the newest. */
  readonly chains: readonly ChainWindow[];
}

/**
 * A chain key a restore needs: the chain, its private key sealed to the master key, and the public key its signed index
 * names, against which a key opened for the restore is checked.
 */
export interface NeededChainKey {
  readonly chain: ChainId;
  readonly sealedKey: ObjectRecord;
  readonly publicKey: PublicKey;
}

/**
 * What a restore to one instant reads: the backups of one chain, and the log that chain lists, extended around the
 * changes of chain by the log that the following chains of the same lineage list.
 */
export interface RestoreSource {
  /** The chain the restore starts from. */
  readonly chain: ChainIndex;
  /** The backups to combine, oldest first: the full one, then the incremental ones it needs. */
  readonly backups: readonly IndexedBackup[];
  /** The log segments to replay, in log order, from the start of the last backup to the target; the last may be partial. */
  readonly segments: readonly IndexedSegment[];
  /**
   * The smallest set of chain keys that opens all of it: the chain's own first, then those of later chains whose key
   * encrypts some of the segments, because the log is encrypted with the key of the latest chain when it is uploaded.
   */
  readonly keys: readonly NeededChainKey[];
  /**
   * The versions of the engine that the chains it reads recorded, each at its start, without repeats: the version
   * that took the chain's full backup. A minor upgrade within a chain is not recorded (see the architecture).
   */
  readonly writtenBy: readonly string[];
}

// What a chain restores: its usable backups, the stretch of log that holds its full backup, extended into the
// following chains, and the range, in milliseconds, from the end of the full backup to where that stretch holds every
// change.
interface Coverage {
  readonly index: ChainIndex;
  readonly backups: readonly IndexedBackup[];
  readonly run: readonly IndexedSegment[];
  readonly start: number;
  readonly end: number;
}

/**
 * Extends a chain's stretch of log with the segments of the following chains, of the same lineage, that continue it:
 * the log the agent listed in a later chain only, around a change of chain, then leaves no false gap. A following
 * chain without a usable full backup, as after a full backup that failed, restores nothing itself: the whole of its
 * log that continues the stretch extends it, and the bridge goes on to the chain after it. At the first following
 * chain with a usable full backup, the stretch goes up to the start of that chain's window, and stops there. A
 * segment that does not continue the stretch, or cannot be used, ends it: the bridge never jumps a gap, nor a change
 * of lineage.
 */
function bridge(
  run: readonly IndexedSegment[],
  index: ChainIndex,
  following: readonly ChainIndex[],
  usable: UsableChains,
  options: WindowOptions,
): readonly IndexedSegment[] {
  const { engine } = options;
  let held = heldUntil(run);
  const extended = [...run];
  for (const next of following) {
    if (next.lineage !== index.lineage) {
      break;
    }
    const nextFull = usable.backups(next)[0];
    const reach = nextFull === undefined ? Number.POSITIVE_INFINITY : nextFull.times.end.getTime();
    const segments = segmentsInOrder(next, engine);
    const last = extended.at(-1);
    let from = last === undefined ? segments.length : segments.findIndex((s) => engine.compare(s.end, last.end) > 0);
    if (from === -1) {
      from = segments.length;
    }
    for (const segment of segments.slice(from)) {
      // Ranges hold whole milliseconds: a stretch that reaches the millisecond before the next window leaves no gap.
      if (held + 1 >= reach) {
        break;
      }
      const tail = extended.at(-1);
      if (!usable.segment(segment) || tail === undefined) {
        return extended;
      }
      if (engine.compare(segment.start, tail.start) === 0) {
        // The same segment, complete in a later chain where an earlier one listed an earlier upload.
        extended[extended.length - 1] = segment;
      } else if (engine.continues(tail.end, segment.start)) {
        extended.push(segment);
      } else {
        return extended;
      }
      held = Math.max(held, heldUntil([segment]));
    }
    if (nextFull !== undefined) {
      break;
    }
  }
  return extended;
}

function coverage(
  index: ChainIndex,
  following: readonly ChainIndex[],
  usable: UsableChains,
  options: WindowOptions,
): Coverage | undefined {
  const backups = usable.backups(index);
  const full = backups[0];
  if (full === undefined) {
    return undefined;
  }
  // A gap in the log after the full backup cuts the window up to the next full backup: the stretch that holds the
  // full backup is the only one used.
  const held = logRuns(index, usable, options.engine).find((segments) =>
    runHolds(segments, full.start, full.end, options.engine),
  );
  if (held === undefined) {
    return undefined;
  }
  const run = bridge(held, index, following, usable, options);
  const start = full.times.end.getTime();
  const end = Math.min(heldUntil(run), options.now.getTime());
  return end >= start ? { index, backups, run, start, end } : undefined;
}

function coverages(chains: readonly ChainIndex[], options: WindowOptions): Coverage[] {
  const usable = new UsableChains(chains, options);
  const ordered = chainsInOrder(chains);
  const found: Coverage[] = [];
  for (const [position, index] of ordered.entries()) {
    const covered = coverage(index, ordered.slice(position + 1), usable, options);
    if (covered !== undefined) {
      found.push(covered);
    }
  }
  return found;
}

/** Merges ranges in milliseconds into sorted ranges apart from one another. */
export function mergeRanges(ranges: readonly { start: number; end: number }[]): { start: number; end: number }[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const range of sorted) {
    const last = merged.at(-1);
    // Ranges hold whole milliseconds: two that touch at the next millisecond leave nothing between them.
    if (last !== undefined && range.start <= last.end + 1) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ start: range.start, end: range.end });
    }
  }
  return merged;
}

function asTimeRange(range: { start: number; end: number }): TimeRange {
  return timeRange(new Date(range.start), new Date(range.end));
}

/**
 * The restore window of a database: the instants a restore can bring it back to, from the chains of the database
 * that a verification accepted.
 *
 * - A chain restores from the end of its full backup, the first instant at which the database is consistent, to the
 *   `changes.end` of the latest segment of the stretch of log that holds the full backup without a gap (see
 *   `heldUntil`): the current segment extends it to its last upload. Times of receipt prove nothing: without
 *   `changes`, a chain restores to no instant. The window never reaches past the current time.
 * - The log that the following chains of the same lineage alone list around a change of chain extends the stretch up
 *   to the start of the next window, through the chains without a usable full backup, so that a change of chain leaves
 *   no false gap.
 * - A gap in the log (a segment missing or unusable, a segment that does not continue the one before, log the
 *   database dropped past its limit) cuts the window until the end of the next usable full backup.
 * - A new lineage, after a restore or a switchover, always starts a new chain from a full backup: a chain never spans
 *   two lineages.
 *
 * @throws If the chains are not all of one database.
 */
export function restoreWindow(chains: readonly ChainIndex[], options: WindowOptions): RestoreWindow {
  const found = coverages(chains, options);
  return {
    ranges: mergeRanges(found).map(asTimeRange),
    chains: found.map((covered) => ({ chain: covered.index.chain, range: asTimeRange(covered) })),
  };
}

/**
 * What a restore to an instant reads: the chain, its backups, its segments and the chain keys that open them; or
 * undefined if the instant is outside the restore window.
 *
 * Of the chains that restore to the instant, the one with the latest backup taken before it is chosen, so that the
 * least log is replayed: a later chain, and in it the latest incremental backup that ended before the instant. The
 * segments run from the one that holds the start of that backup to the first one, at or after the end of the backup,
 * up to which the stretch proves the instant, by the same proof as the window (`heldUntil`): a `changes.end` after the
 * instant in that segment or an earlier one of the stretch. Every change made up to the instant is then in the log up
 * to there, and every instant the window offers is restored. A restore never runs to the end of the log to reach an
 * instant that no `changes.end` proves.
 *
 * @throws If the chains are not all of one database.
 */
export function restoreSource(
  chains: readonly ChainIndex[],
  target: Date,
  options: WindowOptions,
): RestoreSource | undefined {
  const time = target.getTime();
  const { engine } = options;
  let best: { covered: Coverage; backups: readonly IndexedBackup[] } | undefined;
  for (const covered of coverages(chains, options)) {
    if (time < covered.start || time > covered.end) {
      continue;
    }
    // The backups of the chain up to the latest that ended before the instant and whose log the stretch holds.
    let count = 1;
    for (let i = 1; i < covered.backups.length; i++) {
      const backup = covered.backups[i];
      if (
        backup === undefined ||
        backup.times.end.getTime() > time ||
        !runHolds(covered.run, backup.start, backup.end, engine)
      ) {
        break;
      }
      count = i + 1;
    }
    const backups = covered.backups.slice(0, count);
    const latest = backups.at(-1)?.times.end.getTime() ?? Number.NEGATIVE_INFINITY;
    const bestLatest = best?.backups.at(-1)?.times.end.getTime() ?? Number.NEGATIVE_INFINITY;
    // Chains come oldest first: at an equal backup, the newer chain wins.
    if (best === undefined || latest >= bestLatest) {
      best = { covered, backups };
    }
  }
  if (best === undefined) {
    return undefined;
  }

  const { covered, backups } = best;
  const last = backups.at(-1);
  if (last === undefined) {
    return undefined;
  }
  const first = segmentHolding(covered.run, last.start, engine);
  const segments: IndexedSegment[] = [];
  // What the stretch proves up to each segment, as the window reads it: a `changes.end` of an earlier segment holds
  // for the log up to any later one, even when the marks after it go back, after a clock set back between captures.
  let held = heldUntil(covered.run.slice(0, first));
  let proven = false;
  for (const segment of covered.run.slice(first)) {
    segments.push(segment);
    held = Math.max(held, heldUntil([segment]));
    if (engine.compare(segment.end, last.end) >= 0 && held >= time) {
      proven = true;
      break;
    }
  }
  if (!proven) {
    return undefined;
  }

  const usable = new UsableChains(chains, options);
  const keys: NeededChainKey[] = [];
  const add = (chain: ChainId): void => {
    const index = usable.chain(chain);
    if (index !== undefined && !keys.some((key) => key.chain === chain)) {
      keys.push({ chain, sealedKey: index.sealedKeyObject, publicKey: index.chainKey });
    }
  };
  add(covered.index.chain);
  for (const backup of backups) {
    add(backup.object.encryptedWith);
  }
  for (const segment of segments) {
    for (const object of segmentObjects(segment)) add(object.encryptedWith);
  }
  const writtenBy: string[] = [];
  for (const key of keys) {
    const version = usable.chain(key.chain)?.engine.version;
    if (version !== undefined && !writtenBy.includes(version)) writtenBy.push(version);
  }
  return { chain: covered.index, backups, segments, keys, writtenBy };
}

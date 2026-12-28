// When the agent takes a full or an incremental backup (glossary: schedule; docs/adr/0010-restore-window-schedule-
// and-retention.md): computed without side effects from the latest chain of a database, what the agent knows of the
// database now, and the current time, which the caller gives. The engine says whether it takes incremental backups at
// the database's version; the core names no engine.

import { type ChainIndex, type IndexedBackup, segmentObjects } from "../repository/chain-index.js";
import type { BackupKind, Lineage } from "../seams/engine.js";
import { type ChainReadingOptions, logRuns, UsableChains } from "./log.js";

/** When backups are taken, part of the agent's settings. Durations in milliseconds, sizes in bytes. */
export interface BackupSchedule {
  /** How often a full backup starts a new chain. */
  readonly fullEvery: number;
  /** How often an incremental backup is taken, where the engine takes them. */
  readonly incrementalEvery?: number;
  /**
   * The most log, in bytes as stored, that a restore may have to replay after the latest backup: past it, a backup
   * is taken, incremental where the engine takes them, full otherwise. A restore lasts as long as the log it replays,
   * more than the size of the database (architecture, section 7).
   */
  readonly maxLogBytes?: number;
}

const DAY = 86_400_000;

/** The schedule of an agent whose settings name none: a full backup every week, an incremental one every day. */
export const DEFAULT_BACKUP_SCHEDULE = { fullEvery: 7 * DAY, incrementalEvery: DAY } as const satisfies BackupSchedule;

/** How long a full backup may stay due before the agent alerts (`backup-overdue`), at most. */
export const BACKUP_OVERDUE_AFTER = DAY;

/**
 * How long a full backup may stay due before it is overdue, for a database whose full backups come every `fullEvery`:
 * `BACKUP_OVERDUE_AFTER`, or half the interval when that is shorter.
 */
export function backupOverdueAfter(fullEvery: number, overdueAfter = BACKUP_OVERDUE_AFTER): number {
  return Math.min(overdueAfter, fullEvery / 2);
}

/** What the agent knows of a database now. */
export interface DatabaseNow {
  /** The version of the engine the database runs, as the engine writes it. */
  readonly engineVersion: string;
  /** The lineage the database follows. */
  readonly lineage: Lineage;
  /**
   * Whether the capture lost log since the latest segment the chain lists: the database dropped log it retained past
   * its limit, or the capture restarted from a position that does not continue the chain.
   */
  readonly logInterrupted?: boolean;
  /** Whether a directive asks for a full backup, as after a copy back. */
  readonly fullRequested?: boolean;
  /**
   * The backup the agent is taking, if any: until its stream ends and the index lists it, nothing else starts, and a
   * chain whose full backup is running is not one without a full backup.
   */
  readonly running?: BackupKind;
}

/**
 * Why a full backup is due:
 * - `no-chain`: the database has no chain yet;
 * - `requested`: a directive asks for one;
 * - `engine-version`: the database runs another engine or version than the chain records, as after a major version
 *   upgrade: a physical backup restores only into the version it was taken from;
 * - `lineage`: the database follows another lineage, after a restore or a switchover: a chain never spans two;
 * - `log-gap`: the chain's log has a gap after its full backup, which no later backup of the chain bridges;
 * - `unusable-backup`: the chain has no full backup that can be used, or its latest backup cannot be used and the
 *   next incremental one would build on it;
 * - `schedule`: the latest full backup is older than the schedule allows;
 * - `replay`: more log than the schedule allows was uploaded since the latest backup, and the engine takes no
 *   incremental backup at this version.
 */
export type FullBackupReason =
  "no-chain" | "requested" | "engine-version" | "lineage" | "log-gap" | "unusable-backup" | "schedule" | "replay";

/** Why an incremental backup is due: its interval has passed, or more log than allowed was uploaded. */
export type IncrementalBackupReason = "schedule" | "replay";

/** What the agent does now. */
export type BackupDecision =
  | { readonly kind: "full"; readonly reason: FullBackupReason }
  | { readonly kind: "incremental"; readonly reason: IncrementalBackupReason }
  /** Nothing yet: ask again at `next` at the latest, or sooner as log arrives. */
  | { readonly kind: "none"; readonly next: Date }
  /** A backup is running: ask again once it has ended and the index lists it. */
  | { readonly kind: "running" };

/** The size, in bytes as stored, of the log a chain lists after the start of one of its backups. */
export function logSince(chain: ChainIndex, backup: IndexedBackup, options: ChainReadingOptions): number {
  let bytes = 0;
  for (const segment of chain.segments) {
    if (options.engine.compare(segment.end, backup.start) > 0) {
      for (const object of segmentObjects(segment)) bytes += object.size;
    }
  }
  return bytes;
}

/**
 * Decides whether the agent takes a backup now, and which. A full backup starts a new chain.
 *
 * It reads the whole chain, in time linear in its segments (about a tenth of a second for 200 000): the agent calls it
 * when a backup ends, when the time it gave in `next` comes, when a directive arrives, when its capture is
 * interrupted, and as log arrives at most once a minute, never for each segment.
 *
 * @param chain The latest chain of the database, as a verification of the repository or the agent's own index gives
 *   it; undefined if there is none.
 * @param now The current time: the core never reads the clock.
 * @throws If the engine does not support the database's version.
 */
export function nextBackup(
  chain: ChainIndex | undefined,
  database: DatabaseNow,
  schedule: BackupSchedule,
  now: Date,
  options: ChainReadingOptions,
): BackupDecision {
  const { engine } = options;
  const capabilities = engine.capabilities(database.engineVersion);
  const full = (reason: FullBackupReason): BackupDecision => ({ kind: "full", reason });
  if (database.running !== undefined) {
    return { kind: "running" };
  }
  if (chain === undefined) {
    return full("no-chain");
  }
  if (database.fullRequested === true) {
    return full("requested");
  }
  // A new version of the same family, as a minor upgrade, goes on with the chain.
  if (
    chain.engine.name !== engine.name ||
    !engine.supports(chain.engine.version) ||
    engine.versionFamily(chain.engine.version) !== engine.versionFamily(database.engineVersion)
  ) {
    return full("engine-version");
  }
  if (chain.lineage !== database.lineage) {
    return full("lineage");
  }
  const usable = new UsableChains([chain], options);
  const backups = usable.backups(chain);
  const first = backups[0];
  if (first === undefined) {
    return full("unusable-backup");
  }
  // The log from the start of the full backup must hold together to the latest segment the chain lists; it may not
  // have reached the end of the full backup yet.
  const after = logRuns(chain, usable, engine).filter((run) => {
    const last = run.at(-1);
    return last !== undefined && engine.compare(last.end, first.start) > 0;
  });
  const start = after[0]?.[0]?.start;
  if (
    database.logInterrupted === true ||
    after.length > 1 ||
    (start !== undefined && engine.compare(start, first.start) > 0)
  ) {
    return full("log-gap");
  }

  const time = now.getTime();
  const fullDue = first.times.start.getTime() + schedule.fullEvery;
  if (time >= fullDue) {
    return full("schedule");
  }

  const latest = backups.at(-1) ?? first;
  const incremental = capabilities.incrementalBackups;
  if (
    incremental &&
    (latest.number !== chain.backups.length - 1 || latest.basis === undefined || !usable.object(latest.basis))
  ) {
    // The next incremental backup would build on a backup, or a basis, that cannot be used.
    return full("unusable-backup");
  }

  const replay = schedule.maxLogBytes !== undefined && logSince(chain, latest, options) >= schedule.maxLogBytes;
  if (incremental) {
    const incrementalDue =
      schedule.incrementalEvery === undefined
        ? Number.POSITIVE_INFINITY
        : latest.times.start.getTime() + schedule.incrementalEvery;
    if (time >= incrementalDue) {
      return { kind: "incremental", reason: "schedule" };
    }
    if (replay) {
      return { kind: "incremental", reason: "replay" };
    }
    return { kind: "none", next: new Date(Math.min(fullDue, incrementalDue)) };
  }
  if (replay) {
    return full("replay");
  }
  return { kind: "none", next: new Date(fullDue) };
}

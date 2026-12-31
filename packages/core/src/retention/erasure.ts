// After how long, at worst, a piece of data deleted in a database has left its backups (docs/adr/0063): counted from
// its deletion there, not from the upload of the objects that hold it, and computed from the same values as the rules
// Pitrus guides and the deletions it runs. The screens show it wherever a kept duration is chosen or shown.
//
// The delay adds up, in days:
// - the log: a segment that holds the data may stay open until the next backup closes it, on a database that writes
//   little, and is stored only then;
// - with lifecycle rules, the days of the rule, which hold the kept duration, the schedule of the full backups and a
//   day; with Pitrus deleting, the kept duration, the full backup that ends the chain, a day late at most, and the
//   daily run;
// - in a bucket that keeps versions, the days it keeps the version of an object expired or deleted;
// - a day for each of the bucket's own steps: it acts at the first midnight in UTC after the days of a rule.
// Object lock keeps a version at least as long as it says, whatever deletes it.
//
// It covers neither an agent stopped or late, nor a provider late, nor what the engine leaves of a deleted row in its
// own files, which the next full backups copy: the guides say so.

import type { BackupSchedule } from "../backup/schedule.js";
import { type FolderExpiry, lifecycleDays, NONCURRENT_DAYS } from "./lifecycle.js";

const DAY = 86_400_000;
/** The bucket acts at the first midnight in UTC after the days of a rule: up to a day later. */
const MIDNIGHT_DAYS = 1;
/** A full backup ends the chain before it up to a day after its schedule, as `lifecycleDays` counts. */
const LATE_FULL_BACKUP_DAYS = 1;
/** Pitrus deletes once a day. */
const DAILY_RUN_DAYS = 1;

/** What the delay depends on, beside the kept duration. */
export interface ErasureContext {
  readonly schedule: BackupSchedule;
  /** Whether the engine takes incremental backups at the version of the database, each of which closes a segment. */
  readonly incrementalBackups: boolean;
  /** Whether the bucket keeps versions; undefined when it could not be read, which counts as keeping them. */
  readonly versioned?: boolean;
  /** For how many days the bucket locks each object it stores; none without a lock. */
  readonly objectLockDays?: number | null;
}

/** The longest a segment of the log stays open, in days: until the next backup, on a database that writes little. */
function openSegmentDays({ schedule, incrementalBackups }: ErasureContext): number {
  const every = incrementalBackups ? (schedule.incrementalEvery ?? schedule.fullEvery) : schedule.fullEvery;
  return Math.ceil(Math.min(every, schedule.fullEvery) / DAY);
}

/** The days a version stays once its object is expired or deleted; undefined when it stays for ever. */
function versionDays(context: ErasureContext, noncurrentAfterDays: number | undefined): number | undefined {
  if (context.versioned === false) return 0;
  return noncurrentAfterDays === undefined ? undefined : noncurrentAfterDays + MIDNIGHT_DAYS;
}

/** The least the delay can be, whatever the kept duration: an object stored last stays until its lock ends. */
function lockedDays(context: ErasureContext): number {
  const lock = context.objectLockDays ?? 0;
  return lock === 0 ? 0 : openSegmentDays(context) + lock + MIDNIGHT_DAYS;
}

/**
 * The delay under the rules the bucket holds, as read for the folder of the database (`folderExpiry`); undefined when
 * some of its backups or of their versions never go.
 */
export function bucketErasureDays(expiry: FolderExpiry, context: ErasureContext): number | undefined {
  const versions = versionDays(context, expiry.versionDays);
  if (expiry.days === undefined || versions === undefined) return undefined;
  return Math.max(openSegmentDays(context) + expiry.days + MIDNIGHT_DAYS + versions, lockedDays(context));
}

/** Who lets go of the old backups: the rules of the bucket, or Pitrus. */
export type ErasureBy = "lifecycle-rules" | "pitrus";

/**
 * What the delay adds to a kept duration of whole days, and the least it can be: a screen shows the delay of a duration
 * as the person types it (`erasedAfterDays`) without a figure of its own.
 */
export interface ErasureMargins {
  readonly extraDays: number;
  readonly atLeastDays: number;
}

/**
 * The margins once the rules Pitrus guides are in the bucket, for one of the two ways to let go of old backups.
 * `versionsDeletedAfter`: the days the bucket's rules keep a version no longer current, as read; those of the guide by
 * default; null when no rule deletes them.
 *
 * Undefined when the versions stay for ever.
 */
export function erasureMargins(
  by: ErasureBy,
  context: ErasureContext,
  versionsDeletedAfter: number | null = NONCURRENT_DAYS,
): ErasureMargins | undefined {
  const versions = versionDays(context, versionsDeletedAfter ?? undefined);
  if (versions === undefined) return undefined;
  const { fullEvery } = context.schedule;
  const kept =
    by === "lifecycle-rules"
      ? openSegmentDays(context) + lifecycleDays({ keep: 0, fullEvery }) + MIDNIGHT_DAYS
      : Math.ceil(fullEvery / DAY) + LATE_FULL_BACKUP_DAYS + DAILY_RUN_DAYS;
  return { extraDays: kept + versions, atLeastDays: lockedDays(context) };
}

/** After how many days, at worst, data deleted in a database has left its backups, for a kept duration of whole days. */
export function erasedAfterDays(keepDays: number, margins: ErasureMargins): number {
  return Math.max(keepDays + margins.extraDays, margins.atLeastDays);
}

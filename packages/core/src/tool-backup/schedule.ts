// When the interface backs its tool data up, which backups it keeps, and when a failure alerts
// (docs/adr/0032-back-up-the-tool-data-signed-by-a-certified-interface-key.md). Pure functions: the server gives them
// what it keeps of its backups and the time, and acts on what they answer.

import type { Alert } from "../monitoring/alerts.js";
import type { InterfaceId, ToolBackupId } from "./layout.js";

/** A backup every day: 24 hours after the start of the last one that succeeded. */
export const TOOL_BACKUP_EVERY = 24 * 3_600_000;
/** A backup that failed is tried again after five minutes. */
export const TOOL_BACKUP_RETRY = 5 * 60_000;
/** A failure alerts once it has lasted fifteen minutes: three attempts. */
export const TOOL_BACKUP_ALERT_AFTER = 15 * 60_000;

/** What the server keeps of its backups between two looks. */
export interface ToolBackupRecord {
  /** When the last backup that succeeded started. */
  readonly lastSuccess?: Date;
  /** When the last attempt started, whatever it gave. */
  readonly lastAttempt?: Date;
  /** When the first attempt that failed after the last success started; absent while the backups succeed. */
  readonly failingSince?: Date;
  /** When the latest change that a restore must bring back was made. */
  readonly changedAt?: Date;
}

/** Why a backup is due, or undefined if none is. */
export type ToolBackupReason = "first" | "daily" | "change" | "retry";

/**
 * Whether a backup is due now, and why: the first one; 24 hours after the start of the last success; after a change
 * made since then; and after a failure, five minutes after the last attempt, whatever was due.
 */
export function toolBackupDue(record: ToolBackupRecord, now: Date): ToolBackupReason | undefined {
  if (
    record.failingSince !== undefined &&
    record.lastAttempt !== undefined &&
    now.getTime() - record.lastAttempt.getTime() < TOOL_BACKUP_RETRY &&
    now.getTime() >= record.lastAttempt.getTime()
  ) {
    return undefined;
  }
  if (record.failingSince !== undefined) return "retry";
  if (record.lastSuccess === undefined) return "first";
  if (now.getTime() - record.lastSuccess.getTime() >= TOOL_BACKUP_EVERY) return "daily";
  if (record.changedAt !== undefined && record.changedAt.getTime() >= record.lastSuccess.getTime()) return "change";
  // A clock set back: the last success seems to come from the future, and a backup is the safe answer.
  if (now.getTime() < record.lastSuccess.getTime()) return "daily";
  return undefined;
}

/** The alert of backups that fail, once their failure has lasted {@link TOOL_BACKUP_ALERT_AFTER}; undefined otherwise. */
export function toolBackupFailure(record: ToolBackupRecord, now: Date): Alert | undefined {
  if (record.failingSince === undefined) return undefined;
  if (now.getTime() - record.failingSince.getTime() < TOOL_BACKUP_ALERT_AFTER) return undefined;
  return { kind: "tool-backup-failing", time: now };
}

/** A backup as retention sees it. */
export interface KeptToolBackup {
  readonly interface: InterfaceId;
  readonly backup: ToolBackupId;
  readonly created: Date;
}

/** Every backup of the last 24 hours is kept, and the newest of each of the 30 days before. */
export const TOOL_BACKUP_RECENT = 24 * 3_600_000;
export const TOOL_BACKUP_DAYS = 30;

function day(time: Date): string {
  return time.toISOString().slice(0, 10);
}

/**
 * The backups that retention deletes, among verified ones: all but those of the last 24 hours, the newest of each of
 * the 30 UTC days before, and the newest of all.
 */
export function toolBackupsToDelete<Backup extends KeptToolBackup>(
  backups: readonly Backup[],
  now: Date,
): readonly Backup[] {
  const sorted = [...backups].sort((a, b) => b.created.getTime() - a.created.getTime());
  const kept = new Set<Backup>();
  const days = new Set<string>();
  const oldestDay = new Date(now.getTime() - TOOL_BACKUP_RECENT - TOOL_BACKUP_DAYS * 86_400_000);
  for (const [position, backup] of sorted.entries()) {
    const age = now.getTime() - backup.created.getTime();
    if (position === 0 || age < TOOL_BACKUP_RECENT) {
      kept.add(backup);
      days.add(day(backup.created));
      continue;
    }
    if (backup.created.getTime() >= oldestDay.getTime() && !days.has(day(backup.created))) {
      kept.add(backup);
      days.add(day(backup.created));
    }
  }
  return sorted.filter((backup) => !kept.has(backup));
}

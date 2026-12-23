import { describe, expect, it } from "vitest";

import { alertRequest } from "../monitoring/alerts.js";
import { interfaceId, toolBackupIdAt } from "./layout.js";
import {
  TOOL_BACKUP_ALERT_AFTER,
  TOOL_BACKUP_EVERY,
  TOOL_BACKUP_RETRY,
  toolBackupDue,
  toolBackupFailure,
  toolBackupsToDelete,
} from "./schedule.js";

const start = new Date("2026-12-20T10:00:00.000Z");
const later = (milliseconds: number): Date => new Date(start.getTime() + milliseconds);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("when a tool backup is due", () => {
  it("is due at once when none was made yet", () => {
    expect(toolBackupDue({}, start)).toBe("first");
  });

  it("is due 24 hours after the start of the last success", () => {
    const record = { lastSuccess: start, lastAttempt: start };
    expect(toolBackupDue(record, later(TOOL_BACKUP_EVERY - 1))).toBeUndefined();
    expect(toolBackupDue(record, later(TOOL_BACKUP_EVERY))).toBe("daily");
  });

  it("is due after a change made since the start of the last success, even one made while it ran", () => {
    expect(toolBackupDue({ lastSuccess: start, changedAt: later(-1) }, later(MINUTE))).toBeUndefined();
    expect(toolBackupDue({ lastSuccess: start, changedAt: start }, later(MINUTE))).toBe("change");
    expect(toolBackupDue({ lastSuccess: start, changedAt: later(10) }, later(MINUTE))).toBe("change");
  });

  it("waits five minutes after an attempt that failed, whatever else is due", () => {
    const record = { lastSuccess: later(-2 * DAY), lastAttempt: start, failingSince: start, changedAt: start };
    expect(toolBackupDue(record, later(TOOL_BACKUP_RETRY - 1))).toBeUndefined();
    expect(toolBackupDue(record, later(TOOL_BACKUP_RETRY))).toBe("retry");
    expect(toolBackupDue({ lastAttempt: start, failingSince: start }, later(TOOL_BACKUP_RETRY))).toBe("retry");
  });

  it("backs up when the clock went back before the last success", () => {
    expect(toolBackupDue({ lastSuccess: start }, later(-HOUR))).toBe("daily");
    expect(toolBackupDue({ lastAttempt: start, failingSince: start }, later(-HOUR))).toBe("retry");
  });
});

describe("the alert of failing tool backups", () => {
  it("alerts once the failure has lasted fifteen minutes, and names the interface", () => {
    expect(toolBackupFailure({ lastSuccess: start }, later(DAY))).toBeUndefined();
    expect(toolBackupFailure({ failingSince: start }, later(TOOL_BACKUP_ALERT_AFTER - 1))).toBeUndefined();
    const alert = toolBackupFailure({ failingSince: start }, later(TOOL_BACKUP_ALERT_AFTER));
    expect(alert).toEqual({ kind: "tool-backup-failing", time: later(TOOL_BACKUP_ALERT_AFTER) });
    if (alert === undefined) throw new Error("No alert.");
    expect(JSON.parse(alertRequest(alert, "slack").body)).toEqual({
      text: [
        "Pitrus: The backups of the interface's own data keep failing: it could not be set up again from them.",
        "On the interface.",
        "tool-backup-failing, 2026-12-20T10:15:00.000Z",
      ].join("\n"),
    });
    expect(JSON.parse(alertRequest(alert, "json").body)).toEqual({
      kind: "tool-backup-failing",
      message: "The backups of the interface's own data keep failing: it could not be set up again from them.",
      time: "2026-12-20T10:15:00.000Z",
    });
  });
});

describe("the retention of the tool backups", () => {
  const backup = (time: Date, id = "interface-a") => ({
    interface: interfaceId(id),
    backup: toolBackupIdAt(time),
    created: time,
  });
  const now = new Date("2026-12-31T12:00:00.000Z");

  it("keeps every backup of the last 24 hours, and the newest of each of the 30 days before", () => {
    const recent = [backup(new Date("2026-12-31T11:00:00.000Z")), backup(new Date("2026-12-30T13:00:00.000Z"))];
    const yesterdayOlder = backup(new Date("2026-12-30T08:00:00.000Z"));
    const dayBefore = [backup(new Date("2026-12-29T20:00:00.000Z")), backup(new Date("2026-12-29T09:00:00.000Z"))];
    const monthAgo = backup(new Date("2026-12-01T10:00:00.000Z"));
    const tooOld = [backup(new Date("2026-11-29T23:00:00.000Z")), backup(new Date("2026-11-01T10:00:00.000Z"))];
    const deleted = toolBackupsToDelete([...tooOld, monthAgo, ...dayBefore, yesterdayOlder, ...recent], now);
    expect(deleted.map((kept) => kept.backup)).toEqual([
      // The 30th of December is kept by its backup of 13:00, within the last 24 hours.
      yesterdayOlder.backup,
      dayBefore[1]?.backup,
      tooOld[0]?.backup,
      tooOld[1]?.backup,
    ]);
  });

  it("never deletes the newest backup, however old", () => {
    const only = backup(new Date("2025-01-01T00:00:00.000Z"));
    const older = backup(new Date("2024-01-01T00:00:00.000Z"), "interface-b");
    expect(toolBackupsToDelete([older, only], now)).toEqual([older]);
    expect(toolBackupsToDelete([], now)).toEqual([]);
  });

  it("counts the backups of every interface key by their dates", () => {
    const before = backup(new Date("2026-12-20T10:00:00.000Z"), "interface-old");
    const sameDay = backup(new Date("2026-12-20T18:00:00.000Z"), "interface-new");
    expect(toolBackupsToDelete([before, sameDay], now)).toEqual([before]);
  });
});

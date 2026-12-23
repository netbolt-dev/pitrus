import { describe, expect, it } from "vitest";

import type { ToolBackupAttempt } from "../tool-backup.js";
import { databaseDays, dayToShow, DAYS_SHOWN, daysShown, toolBackupDays } from "./days.js";

// Times are built in the local time zone of the machine, as the screen shows them.
const NOW = new Date(2026, 11, 21, 17, 40);
const at = (day: number, hours: number, minutes = 0) => new Date(2026, 11, day, hours, minutes);
const iso = (time: Date) => time.toISOString();
const FORMATS = {
  clock: (time: Date) => `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`,
  day: (time: Date) => `${String(time.getDate())} Dec`,
  dayTime: (time: Date) =>
    `${String(time.getDate())} Dec ${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`,
  duration: (milliseconds: number) => `${String(Math.round(milliseconds / 60_000))} min`,
};
const BASE = { fullBackups: [], silent: false, released: false } as const;

describe("the days of a protected database", () => {
  it("shows 14 local days, today last", () => {
    const days = daysShown(NOW);
    expect(days).toHaveLength(DAYS_SHOWN);
    expect(days.at(-1)).toEqual(at(21, 0));
    expect(days[0]).toEqual(at(8, 0));
  });

  it("tells the days before the protection, the first day from its first restorable minute, and a gap", () => {
    const days = databaseDays(
      {
        ...BASE,
        window: [
          { start: iso(at(14, 3, 2)), end: iso(at(21, 16, 42)) },
          { start: iso(at(21, 16, 53)), end: iso(NOW) },
        ],
        fullBackups: [iso(at(21, 3))],
        protectedFrom: iso(at(14, 2, 50)),
      },
      NOW,
      FORMATS,
    );
    expect(days.map((day) => day.kind)).toEqual([
      ...Array<string>(6).fill("out"),
      ...Array<string>(7).fill("ok"),
      "gap",
    ]);
    expect(days[6]?.state).toEqual({ key: "monitoring.day.from", values: { time: "03:02" } });
    expect(days[6]?.lines).toEqual([{ tone: "none", key: "monitoring.day.protectedFrom", values: { time: "03:02" } }]);
    expect(days[12]?.state).toEqual({ key: "monitoring.day.allDay" });
    expect(days[12]?.lines).toEqual([{ tone: "ok", key: "monitoring.day.noGap" }]);
    const today = days[13];
    expect(today?.state).toEqual({ key: "monitoring.day.gap", values: { duration: "11 min" } });
    expect(today?.lines).toEqual([
      { tone: "err", key: "monitoring.day.gapLine", values: { start: "16:42", end: "16:53", duration: "11 min" } },
      { tone: "ok", key: "monitoring.day.fullBackup", values: { time: "03:00" } },
    ]);
    expect(today?.parts).toEqual([
      { start: 0, end: 1002, tone: "ok" },
      { start: 1002, end: 1013, tone: "err" },
      { start: 1013, end: 1060, tone: "ok" },
    ]);
    expect(dayToShow(days)).toBe(13);
  });

  it("says nothing after a silent agent's last minute, and since when", () => {
    const days = databaseDays(
      { ...BASE, window: [{ start: iso(at(15, 2)), end: iso(at(21, 15, 2)) }], silent: true },
      NOW,
      FORMATS,
    );
    expect(days[13]?.kind).toBe("gap");
    expect(days[13]?.lines).toContainEqual({
      tone: "err",
      key: "monitoring.day.silentSince",
      values: { time: "15:02" },
    });
  });

  it("greys the days the retention took, apart from the days before the protection", () => {
    const days = databaseDays(
      { ...BASE, window: [{ start: iso(at(16, 3)), end: iso(NOW) }], protectedFrom: iso(at(10, 12)) },
      NOW,
      FORMATS,
    );
    expect(days.slice(0, 8).map((day) => day.kind)).toEqual([
      "out",
      "out",
      "gone",
      "gone",
      "gone",
      "gone",
      "gone",
      "gone",
    ]);
    expect(days[2]?.lines).toEqual([{ tone: "none", key: "monitoring.day.notKept" }]);
    expect(days[8]?.lines[0]).toEqual({ tone: "none", key: "monitoring.day.keptFrom", values: { time: "03:00" } });
  });

  it("says that nothing is restorable once the window is empty", () => {
    const days = databaseDays({ ...BASE, window: [], protectedFrom: iso(at(20, 9)) }, NOW, FORMATS);
    expect(days[12]?.kind).toBe("none");
    expect(days[13]?.kind).toBe("none");
    expect(days[11]?.kind).toBe("out");
    expect(dayToShow(days)).toBe(13);
  });
});

describe("the days of the tool backups", () => {
  const attempt = (
    time: Date,
    reason: ToolBackupAttempt["reason"],
    outcome: ToolBackupAttempt["outcome"] = "stored",
  ) => ({
    at: iso(time),
    reason,
    outcome,
    failure: outcome === "failed" ? ("refused" as const) : null,
    size: outcome === "stored" ? 1024 : null,
  });

  it("tells each backup of a day and why it was made", () => {
    const days = toolBackupDays(
      [
        attempt(at(20, 9, 31), "daily"),
        attempt(at(20, 11, 12), "change"),
        attempt(at(20, 11, 21), "change"),
        attempt(at(14, 10, 6), "first"),
      ],
      null,
      NOW,
      FORMATS,
    );
    expect(days[6]?.lines).toEqual([{ tone: "ok", key: "toolBackup.day.first", values: { time: "10:06" } }]);
    expect(days[12]?.state).toEqual({ key: "toolBackup.day.all", values: { count: 3 } });
    expect(days[12]?.lines).toEqual([
      { tone: "ok", key: "toolBackup.day.daily", values: { time: "09:31" } },
      { tone: "ok", key: "toolBackup.day.changes", values: { count: 2, start: "11:12", end: "11:21" } },
    ]);
    expect(days[12]?.parts).toHaveLength(3);
    expect(days[0]?.kind).toBe("out");
  });

  it("groups the failures in a row, still going on or ended by a success", () => {
    const failing = [attempt(at(21, 14, 30), "change", "failed"), attempt(at(21, 14, 35), "retry", "failed")];
    const still = toolBackupDays(failing, iso(at(21, 14, 30)), NOW, FORMATS)[13];
    expect(still?.kind).toBe("none");
    expect(still?.lines).toEqual([
      { tone: "err", key: "toolBackup.day.failingSince", values: { time: "14:30" } },
      { tone: "err", key: "toolBackup.failureRefused" },
    ]);
    const ended = toolBackupDays([...failing, attempt(at(21, 17, 40), "demand")], null, NOW, FORMATS)[13];
    expect(ended?.state).toEqual({ key: "toolBackup.day.gap", values: { failed: 2, stored: 1 } });
    expect(ended?.lines).toEqual([
      { tone: "err", key: "toolBackup.day.failedFrom", values: { start: "14:30", end: "14:35" } },
      { tone: "err", key: "toolBackup.failureRefused" },
      { tone: "ok", key: "toolBackup.day.demand", values: { time: "17:40" } },
    ]);
  });
});

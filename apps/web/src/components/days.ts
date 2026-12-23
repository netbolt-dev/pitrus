// The 14 days of the overview (docs/adr/0023), at the hour of this device, oldest first: for a protected database, what
// its restore window covers of each day, its gaps and its full backups; for the tool backups, each backup of the day
// and how it went (docs/adr/0032). Pure: the screens give the data, the clock and the formats, and translate the keys.
import type { ToolBackupAttempt } from "../tool-backup.js";
import type { MessageKey } from "../i18n/messages.js";
import type { DayPart, Tone } from "../kit/index.js";

export const DAYS_SHOWN = 14;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/**
 * The state of a day: all restorable, with a gap, nothing restorable, not protected yet, or no longer kept: the
 * retention took its backups (a grey day, never red, which would announce a failure).
 */
export type DayKind = "ok" | "gap" | "none" | "out" | "gone";

export const DAY_TONES: Readonly<Record<DayKind, "ok" | "warn" | "err" | "none" | "gone">> = {
  ok: "ok",
  gap: "warn",
  none: "err",
  out: "none",
  gone: "gone",
};

/** A sentence to translate: its key and its values. */
export interface Said {
  readonly key: MessageKey;
  readonly values?: Readonly<Record<string, string | number>>;
}

/** A line under the band of a day, with the tone of its dot. */
export interface DayLine extends Said {
  readonly tone: Extract<Tone, "ok" | "err" | "none">;
}

export interface Day {
  /** The local midnight that starts it. */
  readonly start: Date;
  readonly kind: DayKind;
  readonly state: Said;
  readonly lines: readonly DayLine[];
  readonly parts: readonly DayPart[];
}

/** The formats the sentences take, in the language of the screen. */
export interface Formats {
  /** A time of day, such as 16:42. */
  readonly clock: (time: Date) => string;
  /** A short date, such as 21 Dec. */
  readonly day: (time: Date) => string;
  /** A short date and its time, such as 21 Dec, 16:42. */
  readonly dayTime: (time: Date) => string;
  /** A duration, such as 2 h 38. */
  readonly duration: (milliseconds: number) => string;
}

/** The local midnights of the days shown, oldest first, today last. */
export function daysShown(now: Date): Date[] {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  return Array.from({ length: DAYS_SHOWN }, (_, index) => {
    const day = new Date(today);
    day.setDate(today.getDate() - (DAYS_SHOWN - 1 - index));
    return day;
  });
}

function nextDay(start: Date): Date {
  const next = new Date(start);
  next.setDate(start.getDate() + 1);
  return next;
}

/** Minutes from the start of a day, for a band of 24 hours (a day of 23 or 25 hours is drawn on 24). */
function minutesInto(start: Date, time: number): number {
  return Math.round(((time - start.getTime()) / (nextDay(start).getTime() - start.getTime())) * 1440);
}

export interface WatchedInput {
  /** The moments a restore can reach, in UTC; null before the first full backup. */
  readonly window: readonly { readonly start: string; readonly end: string }[] | null;
  readonly fullBackups: readonly string[];
  /** When its protection began, when the interface knows it. */
  readonly protectedFrom?: string | undefined;
  readonly silent: boolean;
  readonly released: boolean;
}

type Part = readonly [number, number, "ok" | "no" | "out" | "gone"];

/** The 14 days of a protected database. */
export function databaseDays(input: WatchedInput, now: Date, formats: Formats): Day[] {
  const ranges = (input.window ?? [])
    .map((range) => [Date.parse(range.start), Date.parse(range.end)] as const)
    .sort((a, b) => a[0] - b[0]);
  const start = ranges[0]?.[0];
  const protectedFrom = input.protectedFrom === undefined ? undefined : Date.parse(input.protectedFrom);
  const lastEnd = ranges.at(-1)?.[1];
  const gaps: (readonly [number, number])[] = [];
  for (let index = 1; index < ranges.length; index++) {
    const before = ranges[index - 1]?.[1] ?? 0;
    const after = ranges[index]?.[0] ?? 0;
    if (after > before) gaps.push([before, after]);
  }
  // A silent agent, or a released database, adds nothing after its last restorable moment.
  const stop = (input.silent || input.released) && lastEnd !== undefined ? lastEnd : undefined;
  if (stop !== undefined && stop < now.getTime()) gaps.push([stop, now.getTime()]);
  // Backups the retention took: the window opens over a day after the protection began.
  const lost = protectedFrom !== undefined && start !== undefined && start - protectedFrom > DAY;
  const nothing = input.window !== null && ranges.length === 0;
  const fulls = input.fullBackups.map((time) => Date.parse(time));

  return daysShown(now).map((midnight) => {
    const d0 = midnight.getTime();
    const d1 = Math.min(nextDay(midnight).getTime(), now.getTime());
    const parts: Part[] = [];
    const push = (a: number, z: number, kind: Part[2]) => {
      if (z > a) parts.push([a, z, kind]);
    };
    let at = d0;
    if (start === undefined) {
      // No restorable moment at all: nothing yet before the first full backup, or a window left empty since.
      const from = protectedFrom ?? d1;
      push(d0, Math.min(Math.max(from, d0), d1), "out");
      push(Math.max(from, d0), d1, nothing ? "no" : "out");
      at = d1;
    } else if (start > d0) {
      const end = Math.min(start, d1);
      if (lost) {
        push(d0, Math.min(Math.max(protectedFrom, d0), end), "out");
        push(Math.max(protectedFrom, d0), end, "gone");
      } else {
        push(d0, end, "out");
      }
      at = end;
    }
    for (const [from, to] of gaps) {
      if (to <= at || from >= d1) continue;
      push(at, Math.max(at, from), "ok");
      push(Math.max(at, from), Math.min(to, d1), "no");
      at = Math.min(to, d1);
    }
    push(at, d1, "ok");

    const has = (kind: Part[2]) => parts.some((part) => part[2] === kind);
    const kind: DayKind = has("ok") ? (has("no") ? "gap" : "ok") : has("no") ? "none" : has("gone") ? "gone" : "out";
    const lostMinutes = parts.filter((part) => part[2] === "no").reduce((sum, part) => sum + part[1] - part[0], 0);
    const today = d1 === now.getTime();
    const opens = start !== undefined && start > d0 && start < d1 ? formats.clock(new Date(start)) : undefined;
    const state: Said =
      kind === "out"
        ? { key: "monitoring.day.out" }
        : kind === "gone"
          ? { key: "monitoring.day.gone" }
          : kind === "none"
            ? { key: "monitoring.day.none" }
            : kind === "gap"
              ? { key: "monitoring.day.gap", values: { duration: formats.duration(lostMinutes) } }
              : opens !== undefined
                ? { key: "monitoring.day.from", values: { time: opens } }
                : { key: today ? "monitoring.day.untilNow" : "monitoring.day.allDay" };

    const lines: DayLine[] = [];
    if (opens !== undefined) {
      lines.push({
        tone: "none",
        key: has("gone") ? "monitoring.day.keptFrom" : "monitoring.day.protectedFrom",
        values: { time: opens },
      });
    }
    for (const [from, to] of gaps) {
      if (to <= d0 || from >= d1) continue;
      const sameDay = new Date(from).toDateString() === new Date(to).toDateString();
      const since = from < d0 ? formats.dayTime(new Date(from)) : formats.clock(new Date(from));
      if (stop !== undefined && from === stop) {
        lines.push({
          tone: "err",
          key: input.silent ? "monitoring.day.silentSince" : "monitoring.day.releasedSince",
          values: { time: since },
        });
      } else if (sameDay) {
        lines.push({
          tone: "err",
          key: "monitoring.day.gapLine",
          values: {
            start: formats.clock(new Date(from)),
            end: formats.clock(new Date(to)),
            duration: formats.duration(to - from),
          },
        });
      } else {
        lines.push({
          tone: "err",
          key: "monitoring.day.gapAcross",
          values: {
            start: formats.dayTime(new Date(from)),
            end: formats.dayTime(new Date(to)),
            duration: formats.duration(to - from),
          },
        });
      }
    }
    for (const full of fulls) {
      if (full >= d0 && full < d1) {
        lines.push({ tone: "ok", key: "monitoring.day.fullBackup", values: { time: formats.clock(new Date(full)) } });
      }
    }
    if (lines.length === 0) {
      const empty: Readonly<Record<DayKind, DayLine>> = {
        out: { tone: "none", key: "monitoring.day.noCopy" },
        gone: { tone: "none", key: "monitoring.day.notKept" },
        none: { tone: "err", key: "monitoring.day.none" },
        gap: { tone: "ok", key: "monitoring.day.noGap" },
        ok: { tone: "ok", key: "monitoring.day.noGap" },
      };
      lines.push(empty[kind]);
    }
    const BAND = { ok: "ok", no: "err", out: "none", gone: "none" } as const;
    return {
      start: midnight,
      kind,
      state,
      lines,
      parts: parts.map(([from, to, part]) => ({
        start: minutesInto(midnight, from),
        end: minutesInto(midnight, to),
        tone: BAND[part],
      })),
    };
  });
}

/** The day to show first: the latest with something wrong, today otherwise. */
export function dayToShow(days: readonly Day[]): number {
  for (let index = days.length - 1; index >= 0; index--) {
    const kind = days[index]?.kind;
    if (kind === "gap" || kind === "none") return index;
  }
  return days.length - 1;
}

/** The 14 days of the tool backups, from the journal the server keeps of them. */
export function toolBackupDays(
  attempts: readonly ToolBackupAttempt[],
  failingSince: string | null,
  now: Date,
  formats: Formats,
): Day[] {
  const sorted = attempts
    .map((attempt) => ({ ...attempt, time: Date.parse(attempt.at) }))
    .sort((a, b) => a.time - b.time);
  const failing = failingSince === null ? undefined : Date.parse(failingSince);
  return daysShown(now).map((midnight) => {
    const d0 = midnight.getTime();
    const d1 = nextDay(midnight).getTime();
    const list = sorted.filter((attempt) => attempt.time >= d0 && attempt.time < d1);
    const stored = list.filter((attempt) => attempt.outcome === "stored");
    const failed = list.filter((attempt) => attempt.outcome === "failed");
    const kind: DayKind = list.length === 0 ? "out" : stored.length === 0 ? "none" : failed.length > 0 ? "gap" : "ok";
    const state: Said =
      kind === "out"
        ? { key: "toolBackup.day.out" }
        : kind === "none"
          ? { key: "toolBackup.day.none" }
          : kind === "gap"
            ? { key: "toolBackup.day.gap", values: { failed: failed.length, stored: stored.length } }
            : stored.length === 1
              ? { key: "toolBackup.day.one" }
              : { key: "toolBackup.day.all", values: { count: stored.length } };
    const lines: DayLine[] = [];
    // The failures of the day, one line per run of failures in a row: until a success, or still going on.
    for (let index = 0; index < list.length; index++) {
      const first = list[index];
      if (first?.outcome !== "failed") continue;
      let last = first;
      while (list[index + 1]?.outcome === "failed") {
        index++;
        last = list[index] ?? last;
      }
      const ongoing = failing !== undefined && list[index + 1] === undefined && sorted.at(-1)?.time === last.time;
      lines.push(
        ongoing
          ? {
              tone: "err",
              key: "toolBackup.day.failingSince",
              values: { time: formats.clock(new Date(failing)) },
            }
          : first === last
            ? { tone: "err", key: "toolBackup.day.failedAt", values: { time: formats.clock(new Date(first.time)) } }
            : {
                tone: "err",
                key: "toolBackup.day.failedFrom",
                values: { start: formats.clock(new Date(first.time)), end: formats.clock(new Date(last.time)) },
              },
      );
      if (last.failure !== null) lines.push({ tone: "err", key: FAILURE_LINES[last.failure] });
    }
    const changes = stored.filter((attempt) => attempt.reason === "change");
    for (const attempt of stored) {
      const time = formats.clock(new Date(attempt.time));
      if (attempt.reason === "change") {
        if (attempt !== changes[0]) continue;
        const end = changes.at(-1);
        lines.push(
          changes.length === 1 || end === undefined
            ? { tone: "ok", key: "toolBackup.day.changeOne", values: { time } }
            : {
                tone: "ok",
                key: "toolBackup.day.changes",
                values: { count: changes.length, start: time, end: formats.clock(new Date(end.time)) },
              },
        );
      } else {
        lines.push({ tone: "ok", key: STORED_LINES[attempt.reason], values: { time } });
      }
    }
    if (lines.length === 0) lines.push({ tone: "none", key: "toolBackup.day.noBackup" });
    return {
      start: midnight,
      kind,
      state,
      lines,
      parts: list.map((attempt) => ({
        start: minutesInto(midnight, attempt.time),
        tone: attempt.outcome === "stored" ? "ok" : "err",
      })),
    };
  });
}

const STORED_LINES: Readonly<Record<Exclude<ToolBackupAttempt["reason"], "change">, MessageKey>> = {
  first: "toolBackup.day.first",
  daily: "toolBackup.day.daily",
  retry: "toolBackup.day.retry",
  "before-upgrade": "toolBackup.day.beforeUpgrade",
  demand: "toolBackup.day.demand",
};

const FAILURE_LINES: Readonly<Record<NonNullable<ToolBackupAttempt["failure"]>, MessageKey>> = {
  storage: "toolBackup.failureStorage",
  refused: "toolBackup.failureRefused",
  other: "toolBackup.failureOther",
  uncertified: "toolBackup.failureUncertified",
};

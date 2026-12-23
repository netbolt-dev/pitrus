// Times and durations as the screens show them (docs/architecture.md, section 9.1). Under a week, a time is relative
// ("10 s ago", "yesterday 23:47", "Sunday 03:00"); beyond, the date. The exact time and the UTC time go in a tooltip
// (UiRelativeTime). A duration holds in two units. Times are stored in UTC; they are shown in the local time zone, on a
// 24-hour clock in every language, as the time field takes them (UiTimeField).
import type { DateValue } from "@internationalized/date";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

interface Options {
  locale: string;
  /** Now, for tests; the clock of the browser otherwise. */
  now?: Date;
  /** The time zone to show, for tests; the browser's otherwise. */
  timeZone?: string;
}

/** The calendar day of a time in a time zone, as a number of days that can be subtracted. */
function dayNumber(time: Date, timeZone: string | undefined): number {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    .format(time)
    .split("-")
    .map(Number);
  return Date.UTC(parts[0] ?? 0, (parts[1] ?? 1) - 1, parts[2] ?? 1) / DAY;
}

/**
 * The shortest relative format of a locale that still reads as words: the narrow style where it says "3s ago", the
 * short one where the narrow style only puts a sign in front ("-3 s" in French).
 */
function relativeFormat(locale: string): Intl.RelativeTimeFormat {
  const narrow = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "narrow" });
  return /^[-+\u2212]/u.test(narrow.format(-3, "second"))
    ? new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" })
    : narrow;
}

/**
 * A time relative to now, under a week; the date beyond. A time less than a minute ahead reads as past: the clock of
 * the server that gave it runs a little ahead of this device's, as a moment just gone never reads "in 1s".
 */
export function relativeTime(time: Date, { locale, now = new Date(), timeZone }: Options): string {
  const elapsed = now.getTime() - time.getTime();
  const distance = Math.abs(elapsed);
  const sign = elapsed >= 0 || distance < MINUTE ? -1 : 1;
  const relative = relativeFormat(locale);
  const clock = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(time);
  if (distance < MINUTE) {
    return relative.format(sign * Math.max(1, Math.round(distance / SECOND)), "second");
  }
  if (distance < HOUR) {
    return relative.format(sign * Math.round(distance / MINUTE), "minute");
  }
  const days = dayNumber(time, timeZone) - dayNumber(now, timeZone);
  if (days === 0) {
    return relative.format(sign * Math.round(distance / HOUR), "hour");
  }
  if (Math.abs(days) === 1) {
    return `${relative.format(days, "day")} ${clock}`;
  }
  if (Math.abs(days) < 7) {
    const weekday = new Intl.DateTimeFormat(locale, { timeZone, weekday: "long" }).format(time);
    return `${weekday} ${clock}`;
  }
  return new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "short" }).format(time);
}

/**
 * The exact local time, to the second, and the same time in UTC: what the tooltip of a relative time says, through the
 * text kit.exactTime.
 */
export function exactTime(time: Date, { locale, timeZone }: Omit<Options, "now">): { local: string; utc: string } {
  const local = new Intl.DateTimeFormat(locale, {
    timeZone,
    dateStyle: "short",
    timeStyle: "medium",
    hourCycle: "h23",
  }).format(time);
  const utc = new Intl.DateTimeFormat(locale, { timeZone: "UTC", timeStyle: "medium", hourCycle: "h23" }).format(time);
  return { local, utc };
}

/** Whether a day falls outside its bounds, each optional. An empty day is inside: nothing is refused yet. */
export function outsideBounds(
  day: DateValue | undefined,
  min: DateValue | undefined,
  max: DateValue | undefined,
): boolean {
  if (day === undefined) {
    return false;
  }
  return (min !== undefined && day.compare(min) < 0) || (max !== undefined && day.compare(max) > 0);
}

/**
 * A calendar day in words, such as "December 1, 2026". The day is read as a midnight in UTC and formatted in UTC, so
 * that it stays the same day whatever the time zone of the browser.
 */
export function formatDay(day: DateValue, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(day.toDate("UTC"));
}

const UNITS = [
  ["day", DAY],
  ["hour", HOUR],
  ["minute", MINUTE],
  ["second", SECOND],
] as const;

/**
 * A duration as the boards of the canvas write it, in the short style of the language: its two largest units, such as
 * "2 h 38 min" or "7 j 13 h", a zero unit after the first left out. Seconds only under a minute ("25 s"): past it, the
 * minute is the finest unit a screen shows, rounded down.
 */
export function formatDuration(milliseconds: number, locale: string): string {
  const format = (count: number, unit: (typeof UNITS)[number][0]) =>
    new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" }).format(count);
  const total = Math.max(0, Math.round(milliseconds / SECOND)) * SECOND;
  if (total < MINUTE) {
    return format(total / SECOND, "second");
  }
  let rest = total;
  const counts = UNITS.filter(([unit]) => unit !== "second").map(([unit, size]) => {
    const count = Math.floor(rest / size);
    rest -= count * size;
    return { unit, count };
  });
  const first = counts.findIndex(({ count }) => count > 0);
  return counts
    .slice(first, first + 2)
    .filter(({ count }) => count > 0)
    .map(({ count, unit }) => format(count, unit))
    .join(" ");
}

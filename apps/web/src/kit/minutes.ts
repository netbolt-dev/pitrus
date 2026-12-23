// The restorable minutes of a window, as the date and time picker shows them (UiDateTimePicker): the ranges that can
// be reached, to the minute, both ends included; the holes between them, whose bounds are reachable and whose inside
// is not; and, when nothing has come in for a known reason (a silent agent), an open hole from the end of the last
// range up to now. Then, for a day of a time zone, its hours, 23 or 25 on the day its clock changes, and the minutes of
// an hour: each reachable or not, and marked when a hole takes some of its minutes. Pure: the picker gives the clock.
import { type DateValue, toCalendarDateTime, toZoned } from "@internationalized/date";

export const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A stretch of whole minutes, in milliseconds since the epoch, both ends included. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/** A stretch no backup covers: its bounds are reachable, but for an open one, which runs up to now. */
export interface Hole extends Span {
  readonly open: boolean;
}

/** An hour of a day in a time zone: its first instant, and which pass of a repeated hour it is. */
export interface DayHour {
  readonly start: number;
  readonly hour: number;
  readonly pass: "earlier" | "later";
}

/** The ranges in order, each start rounded up to a whole minute and each end down; a range left empty goes. */
export function wholeMinutes(ranges: readonly Span[]): Span[] {
  return ranges
    .map((range) => ({
      start: Math.ceil(range.start / MINUTE) * MINUTE,
      end: Math.floor(range.end / MINUTE) * MINUTE,
    }))
    .filter((range) => range.start <= range.end)
    .sort((a, b) => a.start - b.start);
}

/** The holes between the ranges, and the open one since the end of the last when nothing has come in since. */
export function holesOf(ranges: readonly Span[], missingUntil?: number): Hole[] {
  const holes: Hole[] = [];
  for (let index = 1; index < ranges.length; index++) {
    const before = ranges[index - 1];
    const after = ranges[index];
    if (before !== undefined && after !== undefined && after.start - before.end > MINUTE) {
      holes.push({ start: before.end, end: after.start, open: false });
    }
  }
  const last = ranges.at(-1);
  if (missingUntil !== undefined && last !== undefined && missingUntil - last.end > MINUTE) {
    holes.push({ start: last.end, end: missingUntil, open: true });
  }
  return holes;
}

/** Whether an instant is a reachable minute. */
export function reachable(ranges: readonly Span[], at: number): boolean {
  return at % MINUTE === 0 && ranges.some((range) => range.start <= at && at <= range.end);
}

/** The hole an instant falls in, its bounds excluded. */
export function holeAt(holes: readonly Hole[], at: number): Hole | undefined {
  return holes.find((hole) => hole.start < at && at < hole.end);
}

/** Whether a hole takes minutes from a stretch, both ends included. */
function holeIn(holes: readonly Hole[], from: number, to: number): boolean {
  return holes.some((hole) => Math.max(hole.start + MINUTE, from) <= Math.min(hole.end - MINUTE, to));
}

/** The first instant of a day in a time zone, and that of the next day. */
export function dayBounds(day: DateValue, zone: string): Span {
  const start = toZoned(toCalendarDateTime(day), zone, "earlier").toDate().getTime();
  const end = toZoned(toCalendarDateTime(day.add({ days: 1 })), zone, "earlier")
    .toDate()
    .getTime();
  return { start, end };
}

/** The reachable parts of a day: the ranges cut to it. */
export function dayParts(ranges: readonly Span[], day: DateValue, zone: string): Span[] {
  const { start, end } = dayBounds(day, zone);
  return ranges
    .map((range) => ({ start: Math.max(range.start, start), end: Math.min(range.end, end - MINUTE) }))
    .filter((part) => part.start <= part.end);
}

/** Whether a day has a reachable minute, and whether a hole takes some of its minutes. */
export function dayState(
  ranges: readonly Span[],
  holes: readonly Hole[],
  day: DateValue,
  zone: string,
): { readonly reachable: boolean; readonly marked: boolean } {
  const { start, end } = dayBounds(day, zone);
  const parts = dayParts(ranges, day, zone);
  return { reachable: parts.length > 0, marked: parts.length > 0 && holeIn(holes, start, end - MINUTE) };
}

/**
 * The hours of a day in a time zone, in order: 24, or 23 on the day the clock goes forward, which skips one, or 25 on
 * the day it goes back, which gives one twice, its second pass marked `later`.
 */
export function hoursOf(day: DateValue, zone: string): DayHour[] {
  const { start, end } = dayBounds(day, zone);
  const seen = new Set<number>();
  const hours: DayHour[] = [];
  for (let at = start; at < end; at += HOUR) {
    const hour = Number(
      new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", hourCycle: "h23" }).format(new Date(at)),
    );
    hours.push({ start: at, hour, pass: seen.has(hour) ? "later" : "earlier" });
    seen.add(hour);
  }
  return hours;
}

/** Whether an hour has a reachable minute, and whether a hole takes some of its minutes. */
export function hourState(
  ranges: readonly Span[],
  holes: readonly Hole[],
  hour: DayHour,
): { readonly reachable: boolean; readonly marked: boolean } {
  const last = hour.start + HOUR - MINUTE;
  const open = ranges.some((range) => range.start <= last && range.end >= hour.start);
  return { reachable: open, marked: open && holeIn(holes, hour.start, last) };
}

/**
 * The reachable minute nearest an instant: the window's bound past either end, and in a hole its nearer bound, the
 * earlier one on a tie and in an open hole, whose end cannot be reached.
 */
export function nearestReachable(ranges: readonly Span[], holes: readonly Hole[], at: number): number | undefined {
  const first = ranges[0];
  const last = ranges.at(-1);
  if (first === undefined || last === undefined) {
    return undefined;
  }
  const minute = Math.round(Math.min(Math.max(at, first.start), last.end) / MINUTE) * MINUTE;
  const hole = holeAt(holes, minute);
  if (hole === undefined) {
    return minute;
  }
  return hole.open || minute - hole.start <= hole.end - minute ? hole.start : hole.end;
}

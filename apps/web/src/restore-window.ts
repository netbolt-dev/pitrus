// The restore window as the restore screen uses it (docs/adr/0033): the ranges the monitoring computed, in UTC, read
// to the minute, since a restore targets a whole minute. A range that starts within a minute starts, for the screen,
// at the next whole one: taken as it is, its first instant would fall before the bound and empty the picker's value.

import type { TimeRange } from "./api.js";

const MINUTE = 60_000;

/** A range of whole minutes, in milliseconds since the epoch, both ends included. */
export interface MinuteRange {
  readonly start: number;
  readonly end: number;
}

/** The ranges of a window, to the minute: each start rounded up, each end down; a range left with no minute goes. */
export function minuteRanges(window: readonly TimeRange[]): MinuteRange[] {
  return window
    .map((range) => ({
      start: Math.ceil(new Date(range.start).getTime() / MINUTE) * MINUTE,
      end: Math.floor(new Date(range.end).getTime() / MINUTE) * MINUTE,
    }))
    .filter((range) => range.start <= range.end)
    .sort((a, b) => a.start - b.start);
}

/** The gaps between the ranges: the minutes no backup covers, from the end of one range to the start of the next. */
export function gapsOf(ranges: readonly MinuteRange[]): MinuteRange[] {
  const gaps: MinuteRange[] = [];
  for (let index = 1; index < ranges.length; index++) {
    const before = ranges[index - 1];
    const after = ranges[index];
    if (before !== undefined && after !== undefined && after.start - before.end > MINUTE) {
      gaps.push({ start: before.end, end: after.start });
    }
  }
  return gaps;
}

/** Whether a minute (an ISO instant, UTC) lies in one of the ranges. */
export function inWindow(ranges: readonly MinuteRange[], minute: string): boolean {
  const at = new Date(minute).getTime();
  return at % MINUTE === 0 && ranges.some((range) => range.start <= at && at <= range.end);
}

/**
 * About when the first minute can be restored after the first full backup: the agent sends the log every minute, and
 * proves a minute once the next one is stored; the server reads the storage every minute too.
 */
export function firstMinuteAfter(fullBackup: string): number {
  return Math.ceil(Date.parse(fullBackup) / MINUTE) * MINUTE + 4 * MINUTE;
}

/** An instant of the screen as an ISO string, in UTC. */
export function iso(at: number): string {
  return new Date(at).toISOString();
}

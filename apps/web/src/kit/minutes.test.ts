import { CalendarDate } from "@internationalized/date";
import { describe, expect, it } from "vitest";

import {
  dayParts,
  dayState,
  holeAt,
  holesOf,
  hoursOf,
  hourState,
  MINUTE,
  nearestReachable,
  reachable,
  wholeMinutes,
} from "./minutes.js";

const PARIS = "Europe/Paris";
const at = (iso: string) => new Date(iso).getTime();
// December, in Paris, UTC+1: from the 14th at 03:02 to the 21st at 16:42, then from 16:53 to 17:39, local time.
const RANGES = wholeMinutes([
  { start: at("2026-12-14T02:02:00Z"), end: at("2026-12-21T15:42:00Z") },
  { start: at("2026-12-21T15:53:00Z"), end: at("2026-12-21T16:39:30Z") },
]);

describe("the restorable minutes", () => {
  it("rounds each range to whole minutes, inward", () => {
    expect(RANGES.at(-1)?.end).toBe(at("2026-12-21T16:39:00Z"));
    expect(wholeMinutes([{ start: at("2026-12-21T10:00:30Z"), end: at("2026-12-21T10:00:50Z") }])).toEqual([]);
  });

  it("finds the hole between two ranges, whose bounds are reachable and whose inside is not", () => {
    const holes = holesOf(RANGES);
    expect(holes).toEqual([{ start: at("2026-12-21T15:42:00Z"), end: at("2026-12-21T15:53:00Z"), open: false }]);
    expect(reachable(RANGES, at("2026-12-21T15:42:00Z"))).toBe(true);
    expect(reachable(RANGES, at("2026-12-21T15:47:00Z"))).toBe(false);
    expect(holeAt(holes, at("2026-12-21T15:47:00Z"))).toBe(holes[0]);
    expect(holeAt(holes, at("2026-12-21T15:53:00Z"))).toBeUndefined();
  });

  it("opens a hole up to now when nothing came in since the last range", () => {
    const now = at("2026-12-21T17:40:00Z");
    expect(holesOf(RANGES, now).at(-1)).toEqual({ start: at("2026-12-21T16:39:00Z"), end: now, open: true });
    // A minute late is no hole.
    expect(holesOf(RANGES, at("2026-12-21T16:40:00Z"))).toHaveLength(1);
  });

  it("tells a day reachable, marked when a hole takes some of its minutes", () => {
    const holes = holesOf(RANGES);
    expect(dayState(RANGES, holes, new CalendarDate(2026, 12, 13), PARIS)).toEqual({ reachable: false, marked: false });
    expect(dayState(RANGES, holes, new CalendarDate(2026, 12, 14), PARIS)).toEqual({ reachable: true, marked: false });
    expect(dayState(RANGES, holes, new CalendarDate(2026, 12, 21), PARIS)).toEqual({ reachable: true, marked: true });
    expect(dayParts(RANGES, new CalendarDate(2026, 12, 21), PARIS)).toEqual([
      { start: at("2026-12-20T23:00:00Z"), end: at("2026-12-21T15:42:00Z") },
      { start: at("2026-12-21T15:53:00Z"), end: at("2026-12-21T16:39:00Z") },
    ]);
  });

  it("gives the hours of a day, and marks the hour a hole takes minutes from", () => {
    const holes = holesOf(RANGES);
    const hours = hoursOf(new CalendarDate(2026, 12, 21), PARIS);
    expect(hours).toHaveLength(24);
    const state = (hour: number) => {
      const found = hours.find((item) => item.hour === hour);
      if (found === undefined) throw new Error(`No hour ${String(hour)}`);
      return hourState(RANGES, holes, found);
    };
    expect(state(16)).toEqual({ reachable: true, marked: true });
    expect(state(17)).toEqual({ reachable: true, marked: false });
    expect(state(18)).toEqual({ reachable: false, marked: false });
  });

  it("gives 23 hours on the day the clock goes forward, and one hour twice on the day it goes back", () => {
    const forward = hoursOf(new CalendarDate(2026, 3, 29), PARIS);
    expect(forward.map((hour) => hour.hour)).toEqual([0, 1, ...Array.from({ length: 21 }, (_, index) => index + 3)]);
    const back = hoursOf(new CalendarDate(2026, 10, 25), PARIS);
    expect(back).toHaveLength(25);
    expect(back.filter((hour) => hour.hour === 2).map((hour) => hour.pass)).toEqual(["earlier", "later"]);
    expect(back[3]?.start).toBe(at("2026-10-25T01:00:00Z"));
  });

  it("takes the reachable minute nearest an instant: a bound of the window, or of the hole it falls in", () => {
    const now = at("2026-12-21T17:40:00Z");
    const holes = holesOf(RANGES, now);
    expect(nearestReachable(RANGES, holes, at("2026-12-10T00:00:00Z"))).toBe(at("2026-12-14T02:02:00Z"));
    expect(nearestReachable(RANGES, holes, at("2026-12-21T15:45:00Z"))).toBe(at("2026-12-21T15:42:00Z"));
    expect(nearestReachable(RANGES, holes, at("2026-12-21T15:50:00Z"))).toBe(at("2026-12-21T15:53:00Z"));
    expect(nearestReachable(RANGES, holes, now - 5 * MINUTE)).toBe(at("2026-12-21T16:39:00Z"));
    expect(nearestReachable([], [], now)).toBeUndefined();
  });
});

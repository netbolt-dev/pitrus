import { describe, expect, it } from "vitest";

import { firstMinuteAfter, gapsOf, inWindow, iso, minuteRanges } from "./restore-window.js";

// The restore window to the minute (docs/adr/0033): the picker's bounds, the gaps shown, the minutes refused.

describe("the restore window, to the minute", () => {
  const window = [
    { start: "2026-12-20T09:00:12.345Z", end: "2026-12-20T09:30:59.999Z" },
    { start: "2026-12-20T09:45:00.000Z", end: "2026-12-20T10:00:30.000Z" },
  ];

  it("rounds each start up to the next whole minute and each end down", () => {
    expect(minuteRanges(window).map((range) => [iso(range.start), iso(range.end)])).toEqual([
      ["2026-12-20T09:01:00.000Z", "2026-12-20T09:30:00.000Z"],
      ["2026-12-20T09:45:00.000Z", "2026-12-20T10:00:00.000Z"],
    ]);
  });

  it("leaves out a range that holds no whole minute", () => {
    expect(minuteRanges([{ start: "2026-12-20T09:00:10.000Z", end: "2026-12-20T09:00:50.000Z" }])).toEqual([]);
  });

  it("shows the gap between two ranges, and refuses a minute in it", () => {
    const ranges = minuteRanges(window);
    expect(gapsOf(ranges).map((gap) => [iso(gap.start), iso(gap.end)])).toEqual([
      ["2026-12-20T09:30:00.000Z", "2026-12-20T09:45:00.000Z"],
    ]);
    expect(inWindow(ranges, "2026-12-20T09:01:00.000Z")).toBe(true);
    expect(inWindow(ranges, "2026-12-20T09:00:00.000Z")).toBe(false);
    expect(inWindow(ranges, "2026-12-20T09:31:00.000Z")).toBe(false);
    expect(inWindow(ranges, "2026-12-20T09:45:00.000Z")).toBe(true);
    expect(inWindow(ranges, "2026-12-20T09:46:30.000Z")).toBe(false);
  });

  it("says about when the first minute can be restored, a few minutes after the first copy", () => {
    expect(iso(firstMinuteAfter("2026-12-20T09:00:20.000Z"))).toBe("2026-12-20T09:05:00.000Z");
  });

  it("shows no gap between ranges a minute apart", () => {
    const ranges = minuteRanges([
      { start: "2026-12-20T09:00:00.000Z", end: "2026-12-20T09:10:00.000Z" },
      { start: "2026-12-20T09:10:30.000Z", end: "2026-12-20T09:20:00.000Z" },
    ]);
    expect(gapsOf(ranges)).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";

import { minuteAfter, windowHolds } from "./restore-gestures.js";

describe("the minute a trial restores to", () => {
  const at = (time: string): number => Date.parse(`2026-12-21T${time}:00.000Z`);

  it("is the first whole minute after the row", () => {
    expect(minuteAfter(new Date("2026-12-21T09:33:12.000Z")).toISOString()).toBe("2026-12-21T09:34:00.000Z");
  });

  it("is held only by a range of the window, not in a gap after a copy back", () => {
    const ranges = [
      { start: at("09:00"), end: at("09:40") },
      { start: at("10:05"), end: at("10:20") },
    ];
    expect(windowHolds(ranges, new Date(at("09:33")))).toBe(true);
    expect(windowHolds(ranges, new Date(at("09:50")))).toBe(false);
    expect(windowHolds(ranges, new Date(at("10:10")))).toBe(true);
    expect(windowHolds([], new Date(at("09:33")))).toBe(false);
  });
});

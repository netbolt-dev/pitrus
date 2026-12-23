import { describe, expect, it } from "vitest";

import { CalendarDate } from "@internationalized/date";

import { exactTime, formatDay, formatDuration, outsideBounds, relativeTime } from "./time.js";

const now = new Date("2026-12-20T12:00:00Z");
const options = { locale: "en", now, timeZone: "UTC" };

describe("relativeTime", () => {
  it("counts seconds, minutes and hours on the same day", () => {
    expect(relativeTime(new Date("2026-12-20T11:59:50Z"), options)).toBe("10s ago");
    expect(relativeTime(new Date("2026-12-20T11:48:00Z"), options)).toBe("12m ago");
    expect(relativeTime(new Date("2026-12-20T09:00:00Z"), options)).toBe("3h ago");
  });

  it("reads a time less than a minute ahead as past, the server's clock a little ahead of this device's", () => {
    expect(relativeTime(new Date("2026-12-20T12:00:01Z"), options)).toBe("1s ago");
    expect(relativeTime(new Date("2026-12-20T12:05:00Z"), options)).toBe("in 5m");
  });

  it("names yesterday and the days of the week, with the time", () => {
    expect(relativeTime(new Date("2026-12-19T23:47:00Z"), options)).toBe("yesterday 23:47");
    expect(relativeTime(new Date("2026-12-16T03:00:00Z"), options)).toBe("Wednesday 03:00");
  });

  it("gives the date beyond a week", () => {
    expect(relativeTime(new Date("2026-12-01T03:00:00Z"), options)).toBe("12/1/26");
  });

  it("speaks the language of the interface", () => {
    expect(relativeTime(new Date("2026-12-19T23:47:00Z"), { ...options, locale: "fr" })).toBe("hier 23:47");
  });

  it("stays in words where the narrow style of a language is only a sign", () => {
    // French puts a no-break space between the number and its unit.
    expect(relativeTime(new Date("2026-12-20T11:59:57Z"), { ...options, locale: "fr" })).toBe("il y a 3\u00a0s");
    expect(relativeTime(new Date("2026-12-20T11:48:00Z"), { ...options, locale: "fr" })).toBe("il y a 12\u00a0min");
  });

  it("counts days in the time zone shown", () => {
    // 23:30 in UTC on the 19th is already the 20th in Paris: the same day, not yesterday.
    const late = new Date("2026-12-19T23:30:00Z");
    expect(relativeTime(late, { ...options, timeZone: "Europe/Paris" })).toBe("13h ago");
  });
});

describe("exactTime", () => {
  it("gives the local time to the second, then UTC", () => {
    expect(exactTime(new Date("2026-12-20T08:05:09Z"), { locale: "en", timeZone: "Europe/Paris" })).toEqual({
      local: "12/20/26, 09:05:09",
      utc: "08:05:09",
    });
  });
});

describe("outsideBounds", () => {
  const first = new CalendarDate(2026, 11, 20);
  const last = new CalendarDate(2026, 12, 20);

  it("refuses a day before the first or after the last, and keeps the bounds themselves", () => {
    expect(outsideBounds(new CalendarDate(2026, 11, 19), first, last)).toBe(true);
    expect(outsideBounds(new CalendarDate(2026, 12, 21), first, last)).toBe(true);
    expect(outsideBounds(first, first, last)).toBe(false);
    expect(outsideBounds(last, first, last)).toBe(false);
  });

  it("refuses nothing without a day or without bounds", () => {
    expect(outsideBounds(undefined, first, last)).toBe(false);
    expect(outsideBounds(new CalendarDate(2000, 1, 1), undefined, undefined)).toBe(false);
  });
});

describe("formatDay", () => {
  it("keeps the day whatever the time zone of the process", () => {
    // TZ is read when a format is made: west of UTC, a midnight in UTC is still the day before.
    expect(formatDay(new CalendarDate(2026, 12, 1), "en")).toBe("December 1, 2026");
    expect(formatDay(new CalendarDate(2026, 12, 1), "fr")).toBe("1 décembre 2026");
  });
});

describe("formatDuration", () => {
  it("keeps the two largest units, in the short style with a space before each", () => {
    expect(formatDuration(2 * 3_600_000 + 38 * 60_000 + 7_000, "fr")).toBe("2\u202fh 38\u00a0min");
    expect(formatDuration(7 * 86_400_000 + 13 * 3_600_000 + 5 * 60_000, "fr")).toBe("7\u202fj 13\u202fh");
    expect(formatDuration(11 * 60_000, "en")).toBe("11 min");
  });

  it("shows no seconds past a minute, and leaves out a zero unit after the first", () => {
    expect(formatDuration(29 * 60_000 + 10_000, "en")).toBe("29 min");
    expect(formatDuration(2 * 3_600_000 + 9_000, "en")).toBe("2 hr");
  });

  it("counts seconds under a minute, zero for nothing", () => {
    expect(formatDuration(25_000, "fr")).toBe("25\u202fs");
    expect(formatDuration(0, "en")).toBe("0 sec");
  });
});

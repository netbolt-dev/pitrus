import { inspect } from "node:util";

import { describe, expect, it } from "vitest";

import { reportedExitCode } from "./jobs.js";
import { reservedName, resourceName, Secret, timeRange } from "./values.js";

describe("Secret", () => {
  const secret = Secret.of("hunter2");

  it("hides its text from strings, JSON and inspection", () => {
    expect(String(secret)).toBe("[secret]");
    expect(JSON.stringify({ secret })).toBe('{"secret":"[secret]"}');
    expect(inspect({ secret })).not.toContain("hunter2");
  });

  it("gives its text only when revealed, and compares without revealing", () => {
    expect(secret.reveal()).toBe("hunter2");
    expect(secret.equals(Secret.of("hunter2"))).toBe(true);
    expect(secret.equals(Secret.of("other"))).toBe(false);
  });
});

describe("timeRange", () => {
  it("keeps a copy of its instants", () => {
    const start = new Date("2026-12-19T10:00:00Z");
    const range = timeRange(start, new Date("2026-12-19T10:05:00Z"));
    start.setUTCFullYear(2000);
    expect(range.start.toISOString()).toBe("2026-12-19T10:00:00.000Z");
  });

  it("refuses a range that ends before it starts, or an invalid instant", () => {
    expect(() => timeRange(new Date("2026-12-19T10:05:00Z"), new Date("2026-12-19T10:00:00Z"))).toThrow();
    expect(() => timeRange(new Date("not a date"), new Date())).toThrow();
  });
});

describe("resourceName", () => {
  it("derives the name from its parts", () => {
    expect(resourceName({ purpose: "restore", owner: "db7", detail: "job" })).toBe("pitrus-restore-db7-job");
    expect(resourceName({ purpose: "agent", owner: "a1" })).toBe("pitrus-agent-a1");
  });

  it("refuses parts a host name would not take, and names past 63 characters", () => {
    expect(() => resourceName({ purpose: "Restore", owner: "db7" })).toThrow();
    expect(() => resourceName({ purpose: "restore", owner: "db_7" })).toThrow();
    expect(() => resourceName({ purpose: "restore", owner: "-db7" })).toThrow();
    expect(() => resourceName({ purpose: "restore", owner: "a".repeat(60) })).toThrow();
  });
});

describe("reportedExitCode", () => {
  it("reads the result line the wrapper prints last", () => {
    expect(reportedExitCode("load", ["starting", "pitrus-job-result load 0 ", ""])).toBe(0);
    expect(reportedExitCode("load", ["pitrus-job-result load 255"])).toBe(255);
  });

  it("gives nothing for a task that stopped without reporting, or for a marker that is not last", () => {
    expect(reportedExitCode("load", ["pitrus-job-result replay 0"])).toBeUndefined();
    expect(reportedExitCode("load", ["pitrus-job-result load 0", "then the script went on"])).toBeUndefined();
  });

  it("accepts a decimal code from 0 to 255 only", () => {
    for (const code of ["x", "1.5", "-1", "0x1", "1e2", "256", ""]) {
      expect(reportedExitCode("load", [`pitrus-job-result load ${code}`])).toBeUndefined();
    }
  });
});

describe("reservedName", () => {
  it("is every name Pitrus gives, and no other", () => {
    expect(reservedName(resourceName({ purpose: "restore", owner: "abc" }))).toBe(true);
    for (const name of ["database", "pitrus", "my-pitrus-database"]) expect(reservedName(name)).toBe(false);
  });
});

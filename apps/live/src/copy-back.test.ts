import { type PlatformSession, type PlatformStep, type ResourceName, serverRef } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import {
  copyBackPart,
  parseSamples,
  ReadingSession,
  SAMPLE_MARKER,
  samplerCompose,
  secondsBetween,
  summarizeSamples,
} from "./copy-back.js";

const SAMPLER = {
  image: "postgres:18",
  host: "shared-large-pg18-ab12",
  account: "app",
  database: "app",
  slot: "pitrus",
  everySeconds: 5,
};

describe("the sampler of a copy back", () => {
  it("reads the original every few seconds, its password from the service's environment", () => {
    const compose = samplerCompose(SAMPLER);
    expect(compose).toContain('PGPASSWORD: "${PGPASSWORD}"');
    expect(compose).toContain("-h shared-large-pg18-ab12 -U app -d app");
    expect(compose).toContain("slot_name = 'pitrus'");
    expect(compose).toContain("sleep 5");
    // Compose would read `$` as its own variables: the script's are doubled.
    expect(compose).toContain("$$(date +%s)");
    expect(compose).toContain("external: true");
  });

  it("refuses a name it would put in its script as it is, and a period that is not whole", () => {
    expect(() => samplerCompose({ ...SAMPLER, host: "a; rm -rf /" })).toThrow(/not a name/u);
    expect(() => samplerCompose({ ...SAMPLER, slot: "pitrus'" })).toThrow(/not a name/u);
    expect(() => samplerCompose({ ...SAMPLER, everySeconds: 0.5 })).toThrow(/whole number/u);
  });

  it("reads its samples, those the original did not answer, and a slot it does not have", () => {
    const samples = parseSamples([
      "noise",
      `${SAMPLE_MARKER} 1000 5000 200 30 2`,
      `${SAMPLE_MARKER} 1005 - - - -`,
      `${SAMPLE_MARKER} 1010 9000 -1 12 0\r`,
      `${SAMPLE_MARKER} 1015 15000 4000 900 0`,
    ]);
    expect(samples).toEqual([
      { at: new Date(1_000_000), logBytes: 5000, retainedBytes: 200, locks: 30, clients: 2 },
      { at: new Date(1_005_000) },
      { at: new Date(1_010_000), logBytes: 9000, locks: 12, clients: 0 },
      { at: new Date(1_015_000), logBytes: 15000, retainedBytes: 4000, locks: 900, clients: 0 },
    ]);
    expect(summarizeSamples(samples, new Date(1_000_000), new Date(1_010_000))).toEqual({
      logWrittenBytes: 4000,
      maxRetainedBytes: 200,
      maxLocks: 30,
      unanswered: 1,
    });
    expect(summarizeSamples(samples, new Date(0), new Date(2_000_000)).logWrittenBytes).toBe(10_000);
    expect(summarizeSamples([], new Date(0), new Date(1)).logWrittenBytes).toBe(0);
  });
});

describe("the events of a procedure", () => {
  it("give the seconds between the last events of two steps", () => {
    const events = [
      { step: "stop-applications", event: "acted" as const, at: new Date(10_000) },
      { step: "copy", event: "waiting" as const, at: new Date(20_000) },
      { step: "copy", event: "applied" as const, at: new Date(70_000) },
    ];
    expect(secondsBetween(events, "stop-applications", "copy")).toBe(60);
    expect(secondsBetween(events, "copy", "agent")).toBeUndefined();
  });
});

describe("the session that reads a check's report", () => {
  it("reads the task's logs once, before the job is deleted, and nothing for another job", async () => {
    const calls: string[] = [];
    const inner = {
      readJobLogs: (name: string, task: string) => {
        calls.push(`read ${name} ${task}`);
        return Promise.resolve(["report"]);
      },
      apply: (step: PlatformStep) => {
        calls.push(`apply ${step.kind}`);
        return Promise.resolve({});
      },
    } as unknown as PlatformSession;
    const job = "pitrus-copy-back-p1-check" as ResourceName;
    const server = serverRef("server-1");
    const session = new ReadingSession(inner, job, "copy-back-check");
    await session.apply({ kind: "delete-job", name: "pitrus-other" as ResourceName, server }, {
      state: "absent",
    } as never);
    expect(session.lines).toBeUndefined();
    await session.apply({ kind: "delete-job", name: job, server }, { state: "absent" } as never);
    await session.apply({ kind: "delete-job", name: job, server }, { state: "absent" } as never);
    expect(session.lines).toEqual(["report"]);
    expect(calls).toEqual(["apply delete-job", `read ${job} copy-back-check`, "apply delete-job", "apply delete-job"]);
  });
});

describe("the parts of the trial", () => {
  it("runs both rounds by default, or one, the restore to a later minute after the second", () => {
    expect(copyBackPart({})).toEqual({ name: "both", rounds: [1, 2], final: true });
    expect(copyBackPart({ PITRUS_COPY_BACK_PART: "1" })).toEqual({ name: "1", rounds: [1], final: false });
    expect(copyBackPart({ PITRUS_COPY_BACK_PART: "2" })).toEqual({ name: "2", rounds: [2], final: true });
    expect(() => copyBackPart({ PITRUS_COPY_BACK_PART: "3" })).toThrow(/1, 2 or both/u);
  });
});

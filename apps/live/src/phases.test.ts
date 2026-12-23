import { describe, expect, it } from "vitest";

import { atMost, Phases, selectedPhases } from "./phases.js";

const ALL = ["first-chain", "second-chain", "changed-object"] as const;

describe("the phases of a trial", () => {
  it("plays all of them, or those PITRUS_LIVE_ONLY names, and refuses a name the trial does not have", () => {
    expect([...selectedPhases(ALL, {})]).toEqual([...ALL]);
    expect([...selectedPhases(ALL, { PITRUS_LIVE_ONLY: "changed-object, first-chain" })]).toEqual([
      "first-chain",
      "changed-object",
    ]);
    expect(() => selectedPhases(ALL, { PITRUS_LIVE_ONLY: "first-chain,tampered" })).toThrow(
      "PITRUS_LIVE_ONLY names phases this trial does not have: tampered. Its phases: first-chain, second-chain, changed-object.",
    );
  });

  it("keeps a phase not played by default for when PITRUS_LIVE_ONLY names it", () => {
    const byDefault = ["first-chain", "second-chain"] as const;
    expect([...selectedPhases(ALL, {}, byDefault)]).toEqual(["first-chain", "second-chain"]);
    expect([...selectedPhases(ALL, { PITRUS_LIVE_ONLY: "changed-object" }, byDefault)]).toEqual(["changed-object"]);
    expect([...new Phases("restore", ALL, { environment: {}, byDefault }).selected]).toEqual([...byDefault]);
  });

  it("goes on after a failed phase, then fails naming it and the command that replays it alone", async () => {
    let soft = 0;
    const lines: string[] = [];
    const phases = new Phases("restore", ALL, {
      environment: { PITRUS_LIVE_ONLY: "first-chain,second-chain,changed-object" },
      errors: () => soft,
      log: (line) => lines.push(line),
    });
    const played: string[] = [];
    await phases.run("first-chain", () => {
      played.push("first-chain");
      soft++;
      return Promise.resolve();
    });
    await phases.run("second-chain", () => Promise.reject(new Error("no second chain")));
    await phases.run("changed-object", () => {
      played.push("changed-object");
      return Promise.resolve();
    });
    expect(played).toEqual(["first-chain", "changed-object"]);
    expect(lines.some((line) => /^Phase second-chain: FAILED in 0 min 0\d s: no second chain$/u.test(line))).toBe(true);
    expect(() => {
      phases.finish();
    }).toThrow(
      "Replay the failed phases alone: PITRUS_LIVE_ONLY=first-chain,second-chain pnpm --filter @pitrus/live restore",
    );
  });

  it("skips the phases the run does not play, and passes when none failed", async () => {
    const phases = new Phases("restore", ALL, {
      environment: { PITRUS_LIVE_ONLY: "changed-object" },
      log: () => undefined,
    });
    let played = false;
    await phases.run("first-chain", () => {
      played = true;
      return Promise.resolve();
    });
    expect(played).toBe(false);
    expect(phases.has("changed-object")).toBe(true);
    expect(() => {
      phases.finish();
    }).not.toThrow();
  });

  it("names the parts of a phase, and asks to replay a phase once however many of its parts failed", async () => {
    const lines: string[] = [];
    const phases = new Phases("restore", ALL, { environment: {}, log: (line) => lines.push(line) });
    await phases.run("first-chain", () => Promise.reject(new Error("no minute")), "its minute");
    await phases.run("first-chain", () => Promise.reject(new Error("no restore")), "its restores");
    expect(lines).toContain("Phase first-chain (its minute): FAILED in 0 min 00 s: no minute");
    expect(phases.summary().at(-1)).toBe(
      "Replay the failed phases alone: PITRUS_LIVE_ONLY=first-chain pnpm --filter @pitrus/live restore",
    );
  });

  it("gives the run's prefix in the command that replays a phase of a lane", async () => {
    const phases = new Phases("restore", ALL, {
      environment: { PITRUS_LIVE_PREFIX: "s27a-" },
      log: () => undefined,
    });
    await phases.run("changed-object", () => Promise.reject(new Error("accepted")));
    expect(phases.summary().at(-1)).toBe(
      "Replay the failed phases alone: PITRUS_LIVE_PREFIX=s27a- PITRUS_LIVE_ONLY=changed-object " +
        "pnpm --filter @pitrus/live restore",
    );
  });

  it("runs at most so many bodies at once, the others in the order they came", async () => {
    const running = { now: 0, most: 0 };
    const order: number[] = [];
    const limited = atMost(2);
    await Promise.all(
      [1, 2, 3, 4, 5].map((item) =>
        limited(async () => {
          running.now++;
          running.most = Math.max(running.most, running.now);
          await new Promise((resolve) => setTimeout(resolve, 5));
          order.push(item);
          running.now--;
        }),
      ),
    );
    expect(running.most).toBe(2);
    expect(order).toEqual([1, 2, 3, 4, 5]);
  });

  it("takes one place more once widened, a waiting body first", async () => {
    const running = { now: 0, most: 0 };
    const limited = atMost(1);
    const body = (): Promise<void> =>
      limited(async () => {
        running.now++;
        running.most = Math.max(running.most, running.now);
        await new Promise((resolve) => setTimeout(resolve, 20));
        running.now--;
      });
    const all = Promise.all([body(), body(), body()]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(running.now).toBe(1);
    limited.widen();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(running.now).toBe(2);
    await all;
    expect(running.most).toBe(2);
  });
});

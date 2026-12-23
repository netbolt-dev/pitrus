import { describe, expect, it } from "vitest";

import { receiverStarts, type StreakOptions, waitForStreak } from "./restart.js";

/** A probe that gives the answers in order, then the last one forever, on a clock that moves with each sleep. */
function scripted(answers: readonly boolean[]): { probe: () => Promise<boolean>; options: StreakOptions } {
  let call = 0;
  let clock = 0;
  return {
    probe: () => Promise.resolve(answers[Math.min(call++, answers.length - 1)] ?? false),
    options: {
      streak: 3,
      everyMs: 5_000,
      timeoutMs: 60_000,
      sleep: (ms) => {
        clock += ms;
        return Promise.resolve();
      },
      now: () => clock,
    },
  };
}

describe("the check of a restart", () => {
  it("takes failures in a row for the server going down, not one", async () => {
    const { probe, options } = scripted([true, false, true, false, false, true, true, true, true]);
    await expect(waitForStreak("the server to go down", probe, false, options)).rejects.toThrow(
      "Timed out waiting for the server to go down.",
    );
  });

  it("ends once the streak is reached", async () => {
    const { probe, options } = scripted([true, false, true, false, false, false]);
    await expect(waitForStreak("the server to go down", probe, false, options)).resolves.toBeUndefined();
  });

  it("counts the receiver's starts in its logs", () => {
    expect(receiverStarts(["pitrus-receiver listening on 8080", "{}", "pitrus-receiver listening on 8080"])).toBe(2);
  });
});

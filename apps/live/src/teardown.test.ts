import { describe, expect, it } from "vitest";

import { runEveryStep } from "./teardown.js";

describe("the putting away", () => {
  it("runs every step after one failed, then fails naming it", async () => {
    const done: string[] = [];
    const step = (what: string, fails = false) => ({
      what,
      run: () => {
        done.push(what);
        return fails
          ? Promise.reject(new Error("Timed out waiting for its containers to be gone."))
          : Promise.resolve();
      },
    });
    await expect(
      runEveryStep([
        step("the agent's service", true),
        step("the member's services"),
        step("the databases"),
        step("the step's folder of the bucket"),
      ]),
    ).rejects.toThrow(
      "The putting away failed at 1 step(s):\nthe agent's service: Timed out waiting for its containers to be gone.",
    );
    expect(done).toEqual([
      "the agent's service",
      "the member's services",
      "the databases",
      "the step's folder of the bucket",
    ]);
  });

  it("ends quietly when every step succeeds", async () => {
    await expect(runEveryStep([{ what: "a step", run: () => Promise.resolve() }])).resolves.toBeUndefined();
  });
});

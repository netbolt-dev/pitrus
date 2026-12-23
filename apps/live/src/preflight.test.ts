import { DokployError } from "@pitrus/platform-dokploy";
import { describe, expect, it } from "vitest";

import type { LiveClient, TestAccess } from "./access.js";
import { preflight, problemsOf, tailAnswer } from "./preflight.js";

describe("the checks before a run", () => {
  it("reads a tail refused as too large from Dokploy's 400, and anything else as taken", () => {
    const tooBig = new DokployError(
      "compose.readLogs",
      400,
      '[{"code":"too_big","maximum":10000,"path":["tail"],"message":"Number must be less than or equal to 10000"}]',
    );
    expect(tailAnswer(tooBig)).toBe("refused");
    expect(tailAnswer(new DokployError("compose.readLogs", 400, "Input validation failed"))).toBe("refused");
    expect(tailAnswer(new DokployError("compose.readLogs", 404, "Compose not found"))).toBe("taken");
    expect(tailAnswer(new DokployError("compose.readLogs", 401, "You don't have access"))).toBe("taken");
    expect(tailAnswer(new Error("no answer"))).toBe("taken");
  });

  it("fails naming every problem, and passes when there is none", () => {
    expect(problemsOf([{ ok: true, what: "the owner's key answers" }])).toBeUndefined();
    const error = problemsOf([
      { ok: false, what: "the member sees pitrus-v1: it does not see pitrus-v1" },
      { ok: true, what: "the owner's key answers" },
      { ok: false, what: "the member may create and delete services: canDeleteServices off" },
    ]);
    expect(error?.message).toBe(
      "The run does not start, nothing was deployed:\n" +
        "- the member sees pitrus-v1: it does not see pitrus-v1\n" +
        "- the member may create and delete services: canDeleteServices off",
    );
  });

  it("stops a run whose keys do not answer, before it deploys anything", async () => {
    const refused = { get: () => Promise.reject(new Error("401 refused")) } as unknown as LiveClient;
    const access = { url: "https://dokploy.invalid", bucket: undefined } as unknown as TestAccess;
    await expect(preflight(access, refused, refused, "s27a-")).rejects.toThrow(
      "The run does not start, nothing was deployed:\n- the owner's key answers: 401 refused",
    );
  });
});

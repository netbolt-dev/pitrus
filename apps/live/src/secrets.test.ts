import { describe, expect, it } from "vitest";

import { findSecrets, type KnownSecret, masked, SecretSearch, showsSecret } from "./secrets.js";

const SECRETS: KnownSecret[] = [
  { what: "the token of the heartbeat's address", value: "SECRET-TOKEN-1234" },
  { what: "a short text", value: "abc" },
];
const LINES = ['{"level":"info","url":"http://receiver/heartbeat/SECRET-TOKEN-1234"}', "nothing here", "abc"];

describe("the search for secrets", () => {
  it("names each secret found by what it is and the line's number", () => {
    expect(findSecrets("the agent's logs", LINES, SECRETS)).toEqual([
      "the token of the heartbeat's address in the agent's logs, line 1",
    ]);
    expect(showsSecret(LINES[0] ?? "", SECRETS)).toBe(true);
    expect(showsSecret(LINES[2] ?? "", SECRETS)).toBe(false);
  });

  it("fails a check without printing the secret it found", () => {
    let printed = "";
    try {
      expect(findSecrets("the agent's logs", LINES, SECRETS)).toEqual([]);
    } catch (error) {
      // What Vitest prints of a failed assertion: its message, the value received and the diff.
      const { message, actual, diff } = error as { message: string; actual: unknown; diff?: string };
      printed = [message, JSON.stringify(actual), diff ?? ""].join("\n");
    }
    expect(printed).toContain("the token of the heartbeat's address in the agent's logs, line 1");
    expect(printed).not.toContain("SECRET-TOKEN-1234");
  });

  it("masks the lines that show a secret", () => {
    expect(masked(LINES, SECRETS)).toEqual(["[a line that shows a secret of the trial]", "nothing here", "abc"]);
  });
});

describe("the search of a trial", () => {
  const search = new SecretSearch(SECRETS);

  it("finds by name, masks, and prints received values masked", () => {
    expect(search.leaks("the receiver's logs", LINES)).toEqual([
      "the token of the heartbeat's address in the receiver's logs, line 1",
    ]);
    expect(search.masked(LINES)).toEqual(masked(LINES, SECRETS));
    const printed = search.printable("Alert", [{ kind: "backup-failing", detail: "SECRET-TOKEN-1234" }, { kind: "x" }]);
    expect(printed).toEqual(["[a line that shows a secret of the trial]", 'Alert: {"kind":"x"}']);
    expect(printed.join("\n")).not.toContain("SECRET-TOKEN-1234");
  });
});

import { describe, expect, it } from "vitest";

import { redactEnvironment } from "./compose.js";

describe("redactEnvironment", () => {
  it("hides every value of the environment, the longest first", () => {
    const env = "PASSWORD=correct-horse\nTOKEN=correct-horse-battery\n# a comment\nSHORT=ab";
    const output = "token correct-horse-battery, password correct-horse, flag ab";
    expect(redactEnvironment(output, env)).toBe("token [redacted], password [redacted], flag ab");
  });
});

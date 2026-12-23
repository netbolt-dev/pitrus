import { describe, expect, it } from "vitest";

import packageJson from "../../package.json" with { type: "json" };
import * as core from "../index.js";
import { continueChainIndex, readChainIndex } from "./chain-index.js";
import { verifyRepository } from "./verification.js";

// What the agent and the interface import from @pitrus/core: the readings ADR 0008 gives them. The test reads the
// entry's source, which the package's "." export builds from, rather than its dist/, which the core's own tests do
// not build first.
describe("the entry of @pitrus/core", () => {
  it("is the module this test reads", () => {
    expect(packageJson.name).toBe("@pitrus/core");
    expect(packageJson.exports["."]).toMatchObject({ "@pitrus/source": "./src/index.ts", default: "./dist/index.js" });
  });

  it("exports the readings of an index and the verification", () => {
    expect(core.continueChainIndex).toBe(continueChainIndex);
    expect(core.readChainIndex).toBe(readChainIndex);
    expect(core.verifyRepository).toBe(verifyRepository);
  });
});

// An agent stopped while it abandons a database whose index parts fail: the chains stay open, so the database is not
// released, and the state does not say so. A gesture that waits for `released` reads a closed index then.

import { expect, it } from "vitest";

import { readAgentState, readObjectBytes, stateKey } from "@pitrus/core";

import { eventually, Installation } from "./agent.test-support.js";

it("never says released while a chain of the database is still open", { timeout: 60_000 }, async () => {
  const test = await Installation.create({});
  try {
    test.start();
    await eventually(async () => (await test.chains()).some((chain) => chain.backups.length > 0), "a backup");
    await test.write(6);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await test.stop();
    // The index parts fail: the abandoned database's chains cannot close.
    test.storage.failingKeys = /\/index\//u;
    test.start(test.settings({ abandoned: true }));
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await test.stop();
    test.storage.failingKeys = undefined;
    const bytes = await readObjectBytes(test.storage, stateKey(test.agent), 1 << 20);
    const state = bytes === undefined ? undefined : readAgentState(bytes, test.signingKey.verifyingKey, test.agent);
    expect((await test.chains()).filter((chain) => !chain.closed)).toHaveLength(1);
    expect(state?.databases[0]?.released).toBeUndefined();
    expect(test.database.holdsLog).toBe(true);
  } finally {
    await test.dispose();
  }
});

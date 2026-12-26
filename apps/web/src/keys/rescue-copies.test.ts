import { agentId, ageStreamEncryption, type KeyPair, openSecret, SigningKey, verifyRescueCopy } from "@pitrus/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api.js";
import { fromBase64url } from "./encoding.js";
import { coverAgents, type OpenedKeys } from "./rescue-copies.js";

vi.mock("../api.js", async (load) => ({
  ...(await load<typeof import("../api.js")>()),
  api: { addRescueCopies: vi.fn() },
}));

const INSTALLATION = "installation-one";
let master: KeyPair;
let signingKey: SigningKey;

beforeEach(async () => {
  vi.resetAllMocks();
  vi.mocked(api.addRescueCopies).mockResolvedValue(undefined);
  master = await ageStreamEncryption.generateKeyPair();
  signingKey = SigningKey.generate();
});

function opened(overrides: Partial<OpenedKeys> = {}): OpenedKeys {
  return {
    withoutRescueCopy: { masterPublicKey: master.publicKey, agents: { "agent-one": signingKey.verifyingKey } },
    masterKey: () => Promise.resolve(undefined),
    signingKey: () => Promise.resolve(signingKey),
    ...overrides,
  };
}

/** Lets a copy under way end, and says what was sent. */
async function sentAfter(keys: OpenedKeys) {
  const end = vi.fn(keys.signingKey.bind(keys));
  coverAgents({ ...keys, signingKey: end }, INSTALLATION);
  await new Promise((resolve) => setTimeout(resolve, 200));
  return vi.mocked(api.addRescueCopies).mock.calls;
}

describe("the rescue copies made while the keys are open", () => {
  it("give the agent's key back to the master key alone, signed by that key", async () => {
    const [[copies] = [{}]] = await sentAfter(opened());
    const copy = copies["agent-one"] ?? { sealed: "", signature: "" };
    const agent = agentId("agent-one");
    const label = { installationId: INSTALLATION, usage: "agent-signing-key" as const, agent };
    const back = SigningKey.parse(await openSecret(copy.sealed, master.privateKey, label));
    expect(back.verifyingKey).toBe(signingKey.verifyingKey);
    const signed = { installationId: INSTALLATION, agent, sealed: copy.sealed };
    expect(verifyRescueCopy(signed, signingKey.verifyingKey, fromBase64url(copy.signature))).toBe(true);
    expect(
      verifyRescueCopy({ ...signed, installationId: "x" }, signingKey.verifyingKey, fromBase64url(copy.signature)),
    ).toBe(false);
  });

  it("send nothing for a key that is not the agent's, or a master key that is not the installation's", async () => {
    expect(await sentAfter(opened({ signingKey: () => Promise.resolve(SigningKey.generate()) }))).toEqual([]);
    expect(await sentAfter(opened({ masterKey: () => Promise.reject(new Error("wrong_master_key")) }))).toEqual([]);
    expect(await sentAfter(opened({ withoutRescueCopy: null }))).toEqual([]);
  });

  it("try again the next time when the server could not be reached", async () => {
    vi.mocked(api.addRescueCopies).mockRejectedValueOnce(new Error("unreachable"));
    expect(await sentAfter(opened())).toHaveLength(1);
    expect(await sentAfter(opened())).toHaveLength(2);
  });
});

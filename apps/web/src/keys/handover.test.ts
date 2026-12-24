import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, ApiFailure, type ErrorCode, type ProcedureView } from "../api.js";
import { handOverChainKeys, handOverSealedPlatformKey, handOverSigningKey } from "./flows.js";
import { withKeys } from "./handover.js";
import { reopenKeys, type UnlockedKeys } from "./unlock.js";

vi.mock("../api.js", async (load) => ({
  ...(await load<typeof import("../api.js")>()),
  api: { agents: vi.fn() },
}));
vi.mock("./flows.js", () => ({
  handOverSealedPlatformKey: vi.fn(),
  handOverSigningKey: vi.fn(),
  handOverChainKeys: vi.fn(),
}));
vi.mock("./unlock.js", () => ({ reopenKeys: vi.fn() }));

const KEYS = { opened: "by the browser" } as unknown as UnlockedKeys;
const PROCEDURE = { id: "procedure-one", agentId: "agent-one" } as unknown as ProcedureView;

/** An action the server refuses with each code in turn, then accepts. */
function refusedWith(...codes: ErrorCode[]) {
  const left = [...codes];
  return vi.fn((_confirmation?: string) => {
    const code = left.shift();
    return code === undefined ? Promise.resolve("done") : Promise.reject(new ApiFailure(code));
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(reopenKeys).mockResolvedValue(KEYS);
  vi.mocked(api.agents).mockResolvedValue({
    agents: [{ id: "agent-one", verifyingKey: "verifying" }],
  } as unknown as Awaited<ReturnType<typeof api.agents>>);
});

describe("an action whose keys the server lacks", () => {
  it("goes on once this browser handed each of them over, without a question", async () => {
    const action = refusedWith("platform_key_needed", "signing_key_needed", "chain_keys_needed");
    await expect(withKeys(action, { procedure: PROCEDURE })).resolves.toBe("done");
    expect(action).toHaveBeenCalledTimes(4);
    expect(handOverSealedPlatformKey).toHaveBeenCalledExactlyOnceWith(KEYS);
    expect(handOverSigningKey).toHaveBeenCalledExactlyOnceWith("agent-one", "verifying", KEYS);
    expect(handOverChainKeys).toHaveBeenCalledExactlyOnceWith("procedure-one", undefined, KEYS);
  });

  it("is refused as before when this browser remembers no key: the strict level", async () => {
    vi.mocked(reopenKeys).mockResolvedValue(undefined);
    const action = refusedWith("platform_key_needed");
    await expect(withKeys(action, { procedure: PROCEDURE })).rejects.toMatchObject({ code: "platform_key_needed" });
    expect(action).toHaveBeenCalledOnce();
    expect(handOverSealedPlatformKey).not.toHaveBeenCalled();
  });

  it("is tried again once for each key, never in a loop", async () => {
    const action = refusedWith("platform_key_needed", "platform_key_needed");
    await expect(withKeys(action)).rejects.toMatchObject({ code: "platform_key_needed" });
    expect(action).toHaveBeenCalledTimes(2);
  });

  it("sends a confirmation once, the signature of this browser being enough for the next run", async () => {
    const action = refusedWith("platform_key_needed");
    await expect(withKeys(action, { confirmation: "token" })).resolves.toBe("done");
    expect(action.mock.calls).toEqual([["token"], [undefined]]);
  });

  it("opens no key for another refusal, nor an agent's key outside of a procedure", async () => {
    await expect(withKeys(refusedWith("agent_busy"), { procedure: PROCEDURE })).rejects.toMatchObject({
      code: "agent_busy",
    });
    expect(reopenKeys).not.toHaveBeenCalled();
    await expect(withKeys(refusedWith("signing_key_needed"))).rejects.toMatchObject({ code: "signing_key_needed" });
  });

  it("leaves to the person the key nobody sealed for them", async () => {
    vi.mocked(handOverSealedPlatformKey).mockRejectedValue(new ApiFailure("platform_key_missing"));
    await expect(withKeys(refusedWith("platform_key_needed"))).rejects.toMatchObject({ code: "platform_key_needed" });
    vi.mocked(handOverChainKeys).mockRejectedValue(new ApiFailure("master_key_needed"));
    await expect(withKeys(refusedWith("chain_keys_needed"), { procedure: PROCEDURE })).rejects.toMatchObject({
      code: "chain_keys_needed",
    });
  });
});

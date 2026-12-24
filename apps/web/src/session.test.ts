import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, type ManualDetails, type Session } from "./api.js";
import { prepareBrowser, useVaultStore, vaultState } from "./keys/browser-vault.js";
import { MemoryStore } from "./keys/browser-vault.test-support.js";
import { manualDraft } from "./procedures/manual-draft.js";
import { refresh, state } from "./session.js";

vi.mock("./api.js", async (load) => {
  const actual = await load<typeof import("./api.js")>();
  return {
    ...actual,
    api: { status: vi.fn(), session: vi.fn(), installation: vi.fn(), signOut: vi.fn() },
  };
});

const ada: Session = { account: { id: "ada", name: "Ada" }, method: "passkey" };
const grace: Session = { account: { id: "grace", name: "Grace" }, method: "passkey" };
const DRAFT = { ref: "postgres:1", name: "orders" } as unknown as ManualDetails;

function signedIn(session: Session | undefined): void {
  vi.mocked(api.status).mockResolvedValue({} as Awaited<ReturnType<typeof api.status>>);
  vi.mocked(api.installation).mockResolvedValue({} as Awaited<ReturnType<typeof api.installation>>);
  if (session === undefined) {
    vi.mocked(api.session).mockImplementation(async () => {
      const { ApiFailure } = await import("./api.js");
      throw new ApiFailure("not_signed_in");
    });
  } else {
    vi.mocked(api.session).mockResolvedValue(session);
  }
}

describe("the draft of manual mode", () => {
  beforeEach(async () => {
    signedIn(ada);
    await refresh();
    manualDraft.value = DRAFT;
  });

  it("stays while the same person is signed in", async () => {
    await refresh();
    expect(manualDraft.value).toEqual(DRAFT);
  });

  it("is forgotten once they signed out", async () => {
    signedIn(undefined);
    await refresh();
    expect(manualDraft.value).toBeUndefined();
  });

  it("is forgotten when another account signs in", async () => {
    signedIn(grace);
    await refresh();
    expect(manualDraft.value).toBeUndefined();
  });
});

describe("a session that ended", () => {
  it("is told once, until a session opens again", async () => {
    vi.mocked(api.status).mockResolvedValue({} as Awaited<ReturnType<typeof api.status>>);
    vi.mocked(api.session).mockImplementation(async () => {
      const { ApiFailure } = await import("./api.js");
      throw new ApiFailure("session_ended");
    });
    await refresh();
    expect(state.session).toBeUndefined();
    expect(state.sessionEnded).toBe(true);
    // The server cleared the cookie: the next answer is not_signed_in, and the notice stays until a sign-in.
    signedIn(undefined);
    await refresh();
    expect(state.sessionEnded).toBe(true);
    signedIn(ada);
    await refresh();
    expect(state.sessionEnded).toBe(false);
  });
});

describe("a browser that remembers the keys", () => {
  beforeEach(async () => {
    useVaultStore(new MemoryStore());
    await (await prepareBrowser())?.adopt();
    vi.mocked(api.signOut).mockReset();
  });

  function remembered(value: boolean): void {
    signedIn(ada);
    const installation = { remembered: value } as Awaited<ReturnType<typeof api.installation>>;
    vi.mocked(api.installation).mockResolvedValue(installation);
  }

  it("keeps them while its session lives", async () => {
    remembered(true);
    await refresh();
    expect(await vaultState()).toBeDefined();
    expect(api.signOut).not.toHaveBeenCalled();
  });

  it("forgets them once the session ended, or is bound to it no more", async () => {
    remembered(false);
    await refresh();
    expect(await vaultState()).toBeUndefined();
    await (await prepareBrowser())?.adopt();
    signedIn(undefined);
    await refresh();
    expect(await vaultState()).toBeUndefined();
  });

  it("signs out when it lost them, since nothing it sends would pass", async () => {
    useVaultStore(new MemoryStore());
    remembered(true);
    await refresh();
    expect(api.signOut).toHaveBeenCalledOnce();
    expect(state.session).toBeUndefined();
    expect(state.sessionEnded).toBe(true);
  });
});

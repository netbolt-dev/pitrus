import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, type ManualDetails, type Session } from "./api.js";
import { manualDraft } from "./procedures/manual-draft.js";
import { refresh, state } from "./session.js";

vi.mock("./api.js", async (load) => {
  const actual = await load<typeof import("./api.js")>();
  return {
    ...actual,
    api: { status: vi.fn(), session: vi.fn(), installation: vi.fn() },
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

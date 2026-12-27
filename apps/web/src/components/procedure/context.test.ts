import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSSRApp, h, ref } from "vue";
import { renderToString } from "vue/server-renderer";

import { api, ApiFailure, type ProcedureView } from "../../api.js";
import { remembersKeys } from "../../keys/handover.js";
import { startOnArrival } from "../../procedures/planned.js";
import { type ProcedurePage, provideProcedurePage } from "./context.js";

vi.mock("../../api.js", async (load) => ({
  ...(await load<typeof import("../../api.js")>()),
  api: { procedure: vi.fn(), runProcedure: vi.fn(), cleanUpProcedure: vi.fn(), settings: vi.fn(), keys: vi.fn() },
}));
vi.mock("../../keys/handover.js", () => ({
  remembersKeys: vi.fn(),
  withKeys: (action: () => Promise<unknown>) => action(),
}));

type Shown = Pick<ProcedureView, "state"> &
  Partial<Pick<ProcedureView, "kind" | "goingBack">> & { detail?: Partial<NonNullable<ProcedureView["detail"]>> };

const view = (procedure: string, shown: Shown) =>
  ({
    id: procedure,
    kind: "activate",
    chainKeys: null,
    finished: [],
    detail: null,
    ...shown,
  }) as unknown as ProcedureView;

const id = ref("one");
let page: ProcedurePage;

/** The server's procedure, a state further after each run. */
function goesThrough(...states: [Shown, ...Shown[]]): void {
  let at = 0;
  vi.mocked(api.procedure).mockImplementation((procedure) => Promise.resolve(view(procedure, states[at] ?? states[0])));
  vi.mocked(api.runProcedure).mockImplementation(() => {
    at = Math.min(at + 1, states.length - 1);
    return Promise.resolve(undefined as never);
  });
}

/** What each run said: whether the person agreed to the step's notices. */
const runs = () => vi.mocked(api.runProcedure).mock.calls.map(([, acknowledged]) => acknowledged);

beforeEach(async () => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  id.value = "one";
  vi.mocked(remembersKeys).mockResolvedValue(false);
  vi.mocked(api.settings).mockResolvedValue({ platform: "Platform", platformAccess: null } as never);
  await renderToString(
    createSSRApp({
      setup() {
        page = provideProcedurePage(id);
        return () => h("div");
      },
    }),
  );
});

afterEach(() => {
  page.stop();
  vi.useRealTimers();
});

const RESTART: Shown = {
  state: "unconfirmed",
  detail: { step: "restart", notices: ["restart", "connection-strings"] },
};

describe("the page of a procedure", () => {
  it("starts what was confirmed just before, and goes through the restart accepted then", async () => {
    goesThrough({ state: "ready" }, RESTART, { state: "waiting" });
    startOnArrival("one", { restartAccepted: true });
    await page.load();
    expect(runs()).toEqual([false, true]);
    expect(page.procedure.value?.state).toBe("waiting");
  });

  it("starts nothing on a link, a reload or another tab", async () => {
    goesThrough({ state: "ready" }, { state: "running" });
    await page.load();
    expect(runs()).toEqual([]);
    expect(page.procedure.value?.state).toBe("ready");
  });

  it("stops at a restart nobody accepted, and at a notice the confirmation did not say", async () => {
    goesThrough({ state: "ready" }, RESTART);
    startOnArrival("one");
    await page.load();
    expect(runs()).toEqual([false]);

    id.value = "two";
    goesThrough({ state: "ready" }, { state: "unconfirmed", detail: { notices: ["restart", "later-writes-lost"] } });
    startOnArrival("two", { restartAccepted: true });
    await page.load();
    expect(runs()).toEqual([false, false]);
    expect(page.procedure.value?.state).toBe("unconfirmed");
  });

  it("carries no acceptance over to the next procedure it shows", async () => {
    goesThrough({ state: "ready" }, { state: "finished" });
    startOnArrival("one", { restartAccepted: true });
    await page.load();
    id.value = "two";
    goesThrough(RESTART);
    await page.load();
    expect(runs()).toEqual([false]);
  });

  it("resumes alone what a key this browser remembers stopped, and not again at once", async () => {
    vi.mocked(remembersKeys).mockResolvedValue(true);
    const stopped: Shown = { state: "interrupted", detail: { phase: "run", error: "platform_key_needed" } };
    goesThrough(stopped, stopped, stopped);
    await page.load();
    expect(runs()).toEqual([false]);
    expect(page.procedure.value?.state).toBe("interrupted");
  });

  it.each(["deactivate", "discard", "copy-back", "repoint"] as const)(
    "carries on a %s only on the page where the person ran it",
    async (kind) => {
      vi.mocked(remembersKeys).mockResolvedValue(true);
      const stopped: Shown = { kind, state: "interrupted", detail: { phase: "run", error: "platform_key_needed" } };
      goesThrough(stopped, stopped, { kind, state: "finished" });
      await page.load();
      expect(runs()).toEqual([]);

      await page.run(false);
      expect(runs()).toEqual([false, false]);
      expect(page.procedure.value?.state).toBe("finished");
    },
  );

  it("runs nothing on the procedure the person went on to, for an answer about the one before", async () => {
    let answer: (shown: ProcedureView) => void = () => undefined;
    vi.mocked(api.procedure).mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    startOnArrival("one", { restartAccepted: true });
    const first = page.load();
    await vi.waitFor(() => {
      expect(api.procedure).toHaveBeenCalledWith("one");
    });
    id.value = "two";
    goesThrough({ kind: "discard", state: "ready" });
    await page.load();
    answer(view("one", { state: "ready" }));
    await first;
    expect(runs()).toEqual([]);
    expect(page.procedure.value).toMatchObject({ id: "two", kind: "discard", state: "ready" });
  });

  it("goes on with a clean-up that stopped, by a clean-up", async () => {
    // As by hand, once the person reported a step of it: a run would be refused.
    goesThrough({ state: "awaiting-person", detail: { phase: "clean-up" } });
    await page.load();
    await page.run(false);
    expect(runs()).toEqual([]);
    expect(api.cleanUpProcedure).toHaveBeenCalledWith("one");
  });

  it("resumes alone the way back of an agent's update, and no other clean-up", async () => {
    vi.mocked(remembersKeys).mockResolvedValue(true);
    const stopped: Shown = { state: "interrupted", detail: { phase: "clean-up", error: "platform_key_needed" } };
    goesThrough({ kind: "restore", ...stopped });
    await page.load();
    expect(api.cleanUpProcedure).not.toHaveBeenCalled();

    id.value = "two";
    goesThrough({ kind: "update-agent", goingBack: true, ...stopped });
    await page.load();
    expect(api.cleanUpProcedure).toHaveBeenCalledExactlyOnceWith("two");
    expect(runs()).toEqual([]);
  });

  it("leaves it to the person at the strict level", async () => {
    goesThrough({ state: "interrupted", detail: { phase: "run", error: "platform_key_needed" } });
    await page.load();
    expect(runs()).toEqual([]);
  });

  it("shows the procedure, with its button, when its start is refused", async () => {
    goesThrough({ state: "ready" });
    vi.mocked(api.runProcedure).mockRejectedValue(new ApiFailure("agent_busy"));
    startOnArrival("one");
    await page.load();
    expect(page.error.value).toBe("agent_busy");
    expect(page.procedure.value?.state).toBe("ready");
  });
});

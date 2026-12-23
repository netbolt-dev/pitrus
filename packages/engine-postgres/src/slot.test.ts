import { Secret } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { readSlot, slotQuery } from "./slot.js";
import type { RunningTool, ToolRunner } from "./tools.js";

const ACCESS = { host: "db", port: 5432, account: "pitrus", password: Secret.of("probe-password") };

/** A psql that answers a text at once. */
function answering(text: string): ToolRunner {
  return () => ({
    stdout: new Response(text).body ?? new ReadableStream(),
    exit: Promise.resolve({ code: 0, stderr: "" }),
    interrupt: () => undefined,
  });
}

/** A psql that connects and never answers, until it is interrupted; it records its environment. */
function hungTools(environments: Readonly<Record<string, string>>[]): ToolRunner {
  return (_tool, _args, environment): RunningTool => {
    environments.push(environment);
    let interrupt: () => void = () => undefined;
    const exit = new Promise<{ code: number; stderr: string }>((resolve) => {
      interrupt = () => {
        resolve({ code: 143, stderr: "terminated" });
      };
    });
    const stdout = new ReadableStream<Uint8Array>({
      start(controller) {
        void exit.then(() => {
          controller.close();
        });
      },
    });
    return { stdout, exit, interrupt };
  };
}

describe("the reading of the slot", () => {
  it("tells whether the database dropped the slot's log, and how much it holds", async () => {
    expect(await readSlot(answering("lost|\n"), ACCESS, "pitrus")).toEqual({ status: "lost" });
    expect(await readSlot(answering("reserved|16777216\n"), ACCESS, "pitrus")).toEqual({
      status: "reserved",
      retainedBytes: 16_777_216,
    });
    expect(await readSlot(answering(""), ACCESS, "pitrus")).toBeUndefined();
  });

  it("stops a psql that never answers, and hardens its session", async () => {
    const environments: Readonly<Record<string, string>>[] = [];
    await expect(readSlot(hungTools(environments), ACCESS, "pitrus", { timeoutMs: 50 })).rejects.toThrow(
      /psql exited with code 143/u,
    );
    expect(environments[0]?.PGOPTIONS).toContain("search_path=pg_catalog,pg_temp");
    expect(environments[0]?.PGOPTIONS).toContain("statement_timeout=");
  });

  it("stops psql when its signal aborts, as when the capture that reads stops", async () => {
    const stopping = new AbortController();
    const reading = readSlot(hungTools([]), ACCESS, "pitrus", { signal: stopping.signal });
    setTimeout(() => {
      stopping.abort();
    }, 20);
    const started = Date.now();
    await expect(reading).rejects.toThrow(/psql exited with code 143/u);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("quotes the slot's name", () => {
    expect(slotQuery("it's")).toContain("slot_name = 'it''s'");
  });
});

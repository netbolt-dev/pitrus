import { type DatabaseAccess, Secret } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { identify } from "./connection.js";
import type { ToolRunner } from "./tools.js";

const ACCESS: DatabaseAccess = { host: "db", port: 5432, account: "pitrus", password: Secret.of("not-a-password") };

/** A psql connected to a database that never answers: it waits until it is interrupted. */
function hanging(interrupted: { count: number }): ToolRunner {
  return () => {
    let interrupt: () => void = () => undefined;
    const exit = new Promise<{ code: number; stderr: string }>((resolve) => {
      interrupt = () => {
        interrupted.count++;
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

/** A psql that answers IDENTIFY_SYSTEM and the settings with the lines given, whatever it is asked. */
function answering(lines: readonly string[]): ToolRunner {
  return () => ({
    stdout: new Response(`${lines.join("\n")}\n`).body ?? new ReadableStream(),
    exit: Promise.resolve({ code: 0, stderr: "" }),
    interrupt: () => undefined,
  });
}

describe("the identity of a database", () => {
  it("names a pre-release from server_version, whose server_version_num is the release's", async () => {
    const identity = await identify(
      answering(["7000000000000000001|1|0/3000000|", "16MB", "180000", "18beta1"]),
      ACCESS,
    );
    expect(identity.major).toBe(18);
    expect(identity.release).toBe("18beta1");
  });

  it("names a release from server_version_num, whatever server_version adds", async () => {
    const identity = await identify(
      answering(["7000000000000000001|1|0/3000000|", "16MB", "170004", "17.4 (Debian 17.4-1.pgdg120+2)"]),
      ACCESS,
    );
    expect(identity).toEqual({
      systemIdentifier: "7000000000000000001",
      timeline: 1,
      position: "0/3000000",
      segmentSize: 16 * 1024 * 1024,
      major: 17,
      release: "17.4",
    });
  });

  it("stops psql when the database does not answer in time", async () => {
    const interrupted = { count: 0 };
    await expect(identify(hanging(interrupted), ACCESS, { timeoutMs: 50 })).rejects.toThrow(/psql/u);
    expect(interrupted.count).toBe(1);
  });

  it("stops psql when its signal aborts, as when the capture that asks stops", async () => {
    const interrupted = { count: 0 };
    const stopping = new AbortController();
    const asked = identify(hanging(interrupted), ACCESS, { signal: stopping.signal });
    stopping.abort();
    await expect(asked).rejects.toThrow(/psql/u);
    expect(interrupted.count).toBe(1);
    stopping.abort();
    const already = { count: 0 };
    await expect(identify(hanging(already), ACCESS, { signal: stopping.signal })).rejects.toThrow(/psql/u);
    expect(already.count).toBe(1);
  });
});

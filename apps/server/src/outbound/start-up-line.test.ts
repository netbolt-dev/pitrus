// The start-up of a server that calls public hosts in clear (docs/adr/0034) writes one line naming them, and nothing
// when there are none.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { LoggerService } from "@nestjs/common";
import { describe, expect, it } from "vitest";

import { createApp } from "../app.js";
import { config } from "../server.test-support.js";

async function startLines(hosts: readonly string[]): Promise<string[]> {
  const lines: string[] = [];
  const keep = (message: unknown): void => {
    lines.push(String(message));
  };
  const logger: LoggerService = { log: keep, error: keep, warn: keep, debug: keep, verbose: keep, fatal: keep };
  const folder = mkdtempSync(join(tmpdir(), "pitrus-start-up-"));
  try {
    const app = await createApp(
      { ...config, databasePath: join(folder, "pitrus.sqlite"), clearOutboundHosts: hosts },
      { logger },
    );
    await app.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  return lines.filter((line) => line.includes("PITRUS_ALLOW_CLEAR_OUTBOUND_HOSTS"));
}

describe("the line of the start-up", () => {
  it("names the hosts once when the setting is set, and is not written otherwise", async () => {
    const said = await startLines(["203.0.113.7", "panel.example.com"]);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("203.0.113.7, panel.example.com");
    expect(said[0]).not.toContain(config.setupToken ?? "no-token");
    expect(await startLines([])).toEqual([]);
  });
});

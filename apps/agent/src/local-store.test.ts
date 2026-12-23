// What the agent keeps on its volume, read back as it wrote it, and without a time it cannot read.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DatabaseStore } from "./local-store.js";

let folder: string | undefined;

afterEach(async () => {
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
  folder = undefined;
});

async function store(): Promise<DatabaseStore> {
  folder = await mkdtemp(join(tmpdir(), "pitrus-store-"));
  return new DatabaseStore(folder);
}

describe("the record of a database", () => {
  it("keeps since when a full backup is due across a write and a read", async () => {
    const kept = await store();
    const due = new Date("2026-12-20T10:00:00Z");
    await kept.saveRecord({ chains: [], fullDueSince: due });

    expect((await kept.record())?.fullDueSince).toEqual(due);
  });

  it("leaves out a time it cannot read, rather than a date that is not one", async () => {
    const kept = await store();
    await writeFile(
      join(kept.path, "record.json"),
      JSON.stringify({ version: 1, chains: [], fullDueSince: "not a date" }),
    );

    const record = await kept.record();

    expect(record).toEqual({ chains: [] });
    // Written back whole, as the worker does at its next save.
    if (record !== undefined) await kept.saveRecord(record);
  });
});

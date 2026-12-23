import { type AgentDatabaseSettings, databaseId, Secret } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { copyBackDatabases, fullBackupSeconds, keptOffFacts, repointDatabases } from "./switchover.js";

const ORIGINAL = databaseId("orders");
const OTHER = databaseId("billing");
const COPY = databaseId("orderscopy");

function settings(id: typeof ORIGINAL, abandoned = false): AgentDatabaseSettings {
  return {
    id,
    engine: "postgresql",
    host: `${id}-host`,
    port: 5432,
    account: "pitrus",
    password: Secret.of(`secret-${id}`),
    abandoned,
  };
}

describe("the databases of a copy back", () => {
  it("ask the original once for a full backup, and leave the others as they are", () => {
    const databases = copyBackDatabases([settings(ORIGINAL), settings(OTHER)], ORIGINAL, "pcopy");
    expect(databases.map((database) => [database.id, database.fullBackupRequest])).toEqual([
      [ORIGINAL, "copy-back-pcopy"],
      [OTHER, undefined],
    ]);
  });

  it("refuse an original the agent does not protect", () => {
    expect(() => copyBackDatabases([settings(OTHER)], ORIGINAL, "pcopy")).toThrow(/does not protect/u);
    expect(() => copyBackDatabases([settings(ORIGINAL, true)], ORIGINAL, "pcopy")).toThrow(/does not protect/u);
  });
});

describe("the databases of a repoint", () => {
  it("abandon the original first, then track the copy, whatever the registry holds already", () => {
    for (const registry of [
      [settings(ORIGINAL), settings(OTHER)],
      [settings(ORIGINAL, true), settings(OTHER), settings(COPY)],
    ]) {
      const { abandonOriginal, trackCopy } = repointDatabases(registry, ORIGINAL, settings(COPY, true));
      expect(abandonOriginal.map((database) => [database.id, database.abandoned])).toEqual([
        [ORIGINAL, true],
        [OTHER, false],
      ]);
      expect(trackCopy.map((database) => [database.id, database.abandoned])).toEqual([
        [ORIGINAL, true],
        [OTHER, false],
        [COPY, false],
      ]);
    }
  });

  it("refuse a copy under the original's identifier, or an original the agent does not have", () => {
    expect(() => repointDatabases([settings(ORIGINAL)], ORIGINAL, settings(ORIGINAL))).toThrow(/of its own/u);
    expect(() => repointDatabases([settings(OTHER)], ORIGINAL, settings(COPY))).toThrow(/does not have/u);
  });
});

describe("the facts of a repoint's confirmation", () => {
  it("come from the restore summary, and are empty without one", () => {
    expect(keptOffFacts(null)).toEqual({ secretCommands: [], leftOutVariables: [], subscriptions: [] });
    expect(
      keptOffFacts({
        secretCommands: ["ssl_passphrase_command"],
        leftOutVariables: ["LD_PRELOAD"],
        subscriptions: [{ database: "app", subscription: "feed" }],
      }),
    ).toEqual({
      secretCommands: ["ssl_passphrase_command"],
      leftOutVariables: ["LD_PRELOAD"],
      subscriptions: [{ database: "app", subscription: "feed" }],
    });
  });

  it("give the first full backup's duration in whole seconds, from the original's pace", () => {
    expect(fullBackupSeconds(undefined)).toBeUndefined();
    expect(fullBackupSeconds({ bytes: 1_000_000, seconds: 61.6 })).toBe(62);
    expect(fullBackupSeconds({ bytes: 10, seconds: 0.2 })).toBe(1);
  });
});

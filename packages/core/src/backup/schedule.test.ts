import { describe, expect, it } from "vitest";

import type { ChainIndex } from "../repository/chain-index.js";
import { type EngineCapabilities, lineage } from "../seams/engine.js";
import { FakeEngine } from "../testing/fake-engine.js";
import { ChainBuilder, engine, minute, minutes } from "./chains.test-support.js";
import { type BackupSchedule, type DatabaseNow, nextBackup } from "./schedule.js";

// An engine that takes incremental backups from version 17 only, as it declares through its capabilities: the core
// never reads the version itself.
class VersionedEngine extends FakeEngine {
  constructor() {
    super({ name: engine.name, versions: ["1", "15", "16", "17", "17.2", "17.4"] });
  }

  override capabilities(version: string): EngineCapabilities {
    return { ...super.capabilities(version), incrementalBackups: version === "1" || Number(version) >= 17 };
  }
}

const versioned = new VersionedEngine();
const options = { engine: versioned };
const now: DatabaseNow = { engineVersion: "1", lineage: lineage("1") };
const daily: BackupSchedule = { fullEvery: minutes(7 * 24 * 60), incrementalEvery: minutes(24 * 60) };

// A chain whose full backup ran from minute 0 to 2, with its log received one segment a minute up to minute 10.
function chain(options: { version?: string } = {}): ChainBuilder {
  return new ChainBuilder("a", options).backup(0, 5, 0, 2).log(0, 100, 0);
}

function decide(
  index: ChainIndex | undefined,
  at: number,
  database: Partial<DatabaseNow> = {},
  schedule: BackupSchedule = daily,
  given: { engine?: FakeEngine; unusable?: ReadonlySet<string> } = {},
) {
  return nextBackup(index, { ...now, ...database }, schedule, minute(at), { ...options, ...given });
}

describe("nextBackup", () => {
  it("takes a full backup when the database has no chain", () => {
    expect(decide(undefined, 0)).toEqual({ kind: "full", reason: "no-chain" });
  });

  it("waits until the next backup is due", () => {
    expect(decide(chain().build(), 10)).toEqual({ kind: "none", next: minute(24 * 60) });
  });

  it("takes an incremental backup when its interval has passed", () => {
    expect(decide(chain().build(), 24 * 60)).toEqual({ kind: "incremental", reason: "schedule" });
  });

  it("counts the interval from the latest backup of the chain", () => {
    const index = chain()
      .backup(50, 55, 24 * 60, 24 * 60 + 5)
      .build();
    expect(decide(index, 24 * 60 + 10)).toEqual({ kind: "none", next: minute(48 * 60) });
  });

  it("takes a full backup, a new chain, when the full one is older than the schedule allows", () => {
    expect(decide(chain().build(), 7 * 24 * 60)).toEqual({ kind: "full", reason: "schedule" });
  });

  describe("without incremental backups", () => {
    const v16 = { engineVersion: "16" };

    it("takes none before version 17 of an engine that declares them from 17", () => {
      expect(decide(chain({ version: "16" }).build(), 24 * 60, v16)).toEqual({
        kind: "none",
        next: minute(7 * 24 * 60),
      });
    });

    it("bounds the log to replay with full backups instead", () => {
      const schedule = { ...daily, maxLogBytes: 5000 };
      expect(decide(chain({ version: "16" }).build(), 10, v16, schedule)).toEqual({ kind: "full", reason: "replay" });
    });

    it("takes them from version 17", () => {
      const schedule = { ...daily, maxLogBytes: 5000 };
      expect(decide(chain({ version: "17" }).build(), 10, { engineVersion: "17" }, schedule)).toEqual({
        kind: "incremental",
        reason: "replay",
      });
    });

    it("takes none on an engine that never takes them", () => {
      const never = new FakeEngine({ name: engine.name, capabilities: { incrementalBackups: false } });
      expect(decide(chain().build(), 24 * 60, {}, daily, { engine: never })).toEqual({
        kind: "none",
        next: minute(7 * 24 * 60),
      });
    });
  });

  describe("the log to replay", () => {
    it("takes an incremental backup once the log since the latest backup passes the bound", () => {
      // Ten segments of 1000 bytes since the full backup.
      expect(decide(chain().build(), 10, {}, { ...daily, maxLogBytes: 10_000 })).toEqual({
        kind: "incremental",
        reason: "replay",
      });
      expect(decide(chain().build(), 10, {}, { ...daily, maxLogBytes: 10_001 }).kind).toBe("none");
    });

    it("counts only the log after the start of the latest backup", () => {
      const index = chain().backup(50, 55, 5, 6).build();
      expect(decide(index, 10, {}, { ...daily, maxLogBytes: 5000 })).toEqual({ kind: "incremental", reason: "replay" });
      expect(decide(index, 10, {}, { ...daily, maxLogBytes: 5001 }).kind).toBe("none");
    });
  });

  it("goes on with the chain across a minor upgrade, within the version's family", () => {
    const upgraded = decide(chain({ version: "17.2" }).build(), 10, { engineVersion: "17.4" });
    expect(upgraded).toEqual(decide(chain({ version: "17.4" }).build(), 10, { engineVersion: "17.4" }));
    expect(upgraded.kind).not.toBe("full");
  });

  describe("what forces a full backup", () => {
    it("a directive", () => {
      expect(decide(chain().build(), 10, { fullRequested: true })).toEqual({ kind: "full", reason: "requested" });
    });

    it("a major version upgrade", () => {
      expect(decide(chain({ version: "16" }).build(), 10, { engineVersion: "17" })).toEqual({
        kind: "full",
        reason: "engine-version",
      });
    });

    it("a chain of a version the engine no longer supports", () => {
      expect(decide(chain({ version: "14" }).build(), 10, { engineVersion: "17" })).toEqual({
        kind: "full",
        reason: "engine-version",
      });
    });

    it("a chain of another engine", () => {
      const other = new FakeEngine({ name: "other", versions: ["1"] });
      expect(decide(chain().build(), 10, {}, daily, { engine: other })).toEqual({
        kind: "full",
        reason: "engine-version",
      });
    });

    it("a new lineage, after a restore or a switchover", () => {
      expect(decide(chain().build(), 10, { lineage: lineage("2") })).toEqual({ kind: "full", reason: "lineage" });
    });

    it("log the database dropped, as the agent saw it", () => {
      expect(decide(chain().build(), 10, { logInterrupted: true })).toEqual({ kind: "full", reason: "log-gap" });
    });

    it("a gap in the chain's log after its full backup", () => {
      const index = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 40, 0).log(50, 80, 5).build();
      expect(decide(index, 10)).toEqual({ kind: "full", reason: "log-gap" });
    });

    it("a segment the verification refused", () => {
      const index = chain().build();
      const refused = new Set([index.segments[3]?.object.key ?? ""]);
      expect(decide(index, 10, {}, daily, { unusable: refused })).toEqual({ kind: "full", reason: "log-gap" });
    });

    it("a full backup that cannot be used", () => {
      const index = chain().build();
      const refused = new Set([index.backups[0]?.object.key ?? ""]);
      expect(decide(index, 10, {}, daily, { unusable: refused })).toEqual({ kind: "full", reason: "unusable-backup" });
      expect(decide(new ChainBuilder("a").log(0, 50, 0).build(), 10)).toEqual({
        kind: "full",
        reason: "unusable-backup",
      });
    });

    it("a latest backup, or its basis, that the next incremental one cannot build on", () => {
      const index = chain().backup(50, 55, 5, 6).build();
      const backup = new Set([index.backups[1]?.object.key ?? ""]);
      expect(decide(index, 10, {}, daily, { unusable: backup })).toEqual({ kind: "full", reason: "unusable-backup" });
      const basis = new Set([index.backups[1]?.basis?.key ?? ""]);
      expect(decide(index, 10, {}, daily, { unusable: basis })).toEqual({ kind: "full", reason: "unusable-backup" });
      const withoutBasis = new ChainBuilder("a").backup(0, 5, 0, 2, { basis: false }).log(0, 100, 0).build();
      expect(decide(withoutBasis, 10)).toEqual({ kind: "full", reason: "unusable-backup" });
    });
  });

  it("starts nothing while a backup runs, even the full backup of a chain that lists none yet", () => {
    const opened = new ChainBuilder("e").build();
    expect(decide(opened, 10)).toEqual({ kind: "full", reason: "unusable-backup" });
    expect(decide(opened, 10, { running: "full" })).toEqual({ kind: "running" });
    expect(decide(chain().build(), 24 * 60, { running: "incremental" })).toEqual({ kind: "running" });
  });

  it("does not take a second full backup while the log has not reached the end of the first", () => {
    const fresh = new ChainBuilder("a").backup(0, 25, 0, 2).segment(0, 10, 0, 1).build();
    expect(decide(fresh, 2).kind).toBe("none");
    expect(decide(new ChainBuilder("a").backup(0, 25, 0, 2).build(), 2).kind).toBe("none");
  });

  it("refuses a version the engine does not support", () => {
    expect(() => decide(chain().build(), 10, { engineVersion: "9" })).toThrow(/version 9/u);
  });
});

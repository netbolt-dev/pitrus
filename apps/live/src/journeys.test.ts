import { describe, expect, it } from "vitest";

import {
  chosenModes,
  chosenVersions,
  completeSegment,
  isCompleteSegment,
  type JourneyPhase,
  largeDatabaseArguments,
  needsOf,
  PLAYED_BY_DEFAULT,
} from "./journeys.js";

describe("the journeys", () => {
  it("plays every phase by default but the large database's, which runs alone", () => {
    expect(PLAYED_BY_DEFAULT).toEqual([
      "install",
      "settle",
      "protect",
      "restore",
      "copy-back",
      "repoint",
      "come-back",
      "alert",
      "deactivate",
    ]);
  });

  it("plays first, as their set-up, the phases a phase played alone needs", () => {
    const of = (...phases: JourneyPhase[]): JourneyPhase[] => [...needsOf(new Set(phases))].sort();
    expect(of("restore")).toEqual(["install", "protect", "restore", "settle"]);
    expect(of("large-database")).toEqual(["install", "large-database", "settle"]);
    expect(of("install")).toEqual(["install"]);
    expect(of("alert", "repoint")).toEqual(["alert", "install", "protect", "repoint", "settle"]);
  });

  it("tries the sealed mode unless told, and refuses a mode that does not exist", () => {
    expect(chosenModes({})).toEqual(["sealed"]);
    expect(chosenModes({ PITRUS_LIVE_MODES: "manual, sealed" })).toEqual(["sealed", "manual"]);
    expect(() => chosenModes({ PITRUS_LIVE_MODES: "sealed,open" })).toThrow(
      "PITRUS_LIVE_MODES names modes that do not exist: open. Its modes: sealed, disposable, manual.",
    );
  });

  it("tries the five versions unless told, and refuses one it does not try", () => {
    expect(chosenVersions({})).toEqual([15, 16, 17, 18, 19]);
    expect(chosenVersions({ PITRUS_LIVE_VERSIONS: "18, 15" })).toEqual([15, 18]);
    expect(() => chosenVersions({ PITRUS_LIVE_VERSIONS: "14" })).toThrow(
      "PITRUS_LIVE_VERSIONS names versions the journeys do not try: 14. Its versions: 15, 16, 17, 18, 19.",
    );
  });

  it("finds a complete segment of a database's log, never the upload of the current one", async () => {
    expect(isCompleteSegment("agent-1/db-1/chains/c1/log/000000010000000000000003", "db-1")).toBe(true);
    expect(isCompleteSegment("agent-1/db-1/chains/c1/log/000000010000000000000004.current-2", "db-1")).toBe(false);
    expect(isCompleteSegment("agent-1/db-2/chains/c1/log/000000010000000000000003", "db-1")).toBe(false);
    expect(isCompleteSegment("agent-1/db-1/chains/c1/index/part-1", "db-1")).toBe(false);
    const keys = [
      "agent-1/db-1/chains/c1/backups/b1",
      "agent-1/db-1/chains/c1/log/000000010000000000000004.current-2",
      "agent-1/db-1/chains/c1/log/000000010000000000000003",
    ];
    const repository = {
      list: async function* (): AsyncIterable<string> {
        for (const key of keys) yield await Promise.resolve(key);
      },
    };
    expect(await completeSegment(repository as never, "db-1")).toBe(
      "agent-1/db-1/chains/c1/log/000000010000000000000003",
    );
    expect(await completeSegment(repository as never, "db-2")).toBeUndefined();
  });

  it("reads the start-up arguments of a database, none when it has none", () => {
    expect(largeDatabaseArguments({ args: ["-c", "wal_level=logical"] })).toEqual(["-c", "wal_level=logical"]);
    expect(largeDatabaseArguments({ args: null })).toEqual([]);
  });
});

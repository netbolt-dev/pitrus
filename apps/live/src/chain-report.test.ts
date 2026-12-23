import type { ChainIndex } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { describeChains, scheduledChains } from "./chain-report.js";

/** A chain with only what the report reads. */
function chain(fields: Partial<Record<keyof ChainIndex, unknown>>): ChainIndex {
  return {
    chain: "20261220-214145-680-baf2ec",
    lineage: "7321/1",
    backups: [],
    segments: [],
    parts: 1,
    written: new Date("2026-12-20T21:42:00Z"),
    closed: false,
    ...fields,
  } as unknown as ChainIndex;
}

describe("the report of a database's chains", () => {
  it("tells each chain's lineage, predecessor, backups, segments and state", () => {
    const lines = describeChains([
      chain({
        backups: [{ kind: "full", times: { start: new Date("2026-12-20T21:41:45Z"), end: new Date() } }],
        segments: [{ name: "000000010000000000000002" }, { name: "000000010000000000000003" }],
        closed: true,
      }),
      chain({ chain: "20261220-214300-000-aaaaaa", previousChain: "20261220-214145-680-baf2ec", parts: 2 }),
    ]);
    expect(lines).toEqual([
      "chain 20261220-214145-680-baf2ec; lineage 7321/1; after none; backups [full 2026-12-20T21:41:45.000Z]; " +
        "segments 2 (000000010000000000000002 to 000000010000000000000003); parts 1, written 2026-12-20T21:42:00.000Z; " +
        "closed",
      "chain 20261220-214300-000-aaaaaa; lineage 7321/1; after 20261220-214145-680-baf2ec; backups []; segments 0; " +
        "parts 2, written 2026-12-20T21:42:00.000Z; open",
    ]);
  });

  it("counts as scheduled only a chain that follows the one before, in its lineage, a schedule after its full backup", () => {
    const first = chain({
      chain: "a",
      backups: [{ kind: "full", times: { start: new Date("2026-12-21T00:42:45Z"), end: new Date() } }],
      closed: true,
    });
    // Started four minutes later, its full backup not listed yet: its index was written then.
    const scheduled = chain({ chain: "b", previousChain: "a", written: new Date("2026-12-21T00:46:45Z") });
    expect(scheduledChains([first, scheduled], 240_000)).toEqual([scheduled]);
    expect(scheduledChains([first, scheduled], undefined)).toEqual([]);
    // Too soon for the schedule: started again for another reason.
    expect(scheduledChains([first, scheduled], 300_000)).toEqual([]);
    // Another lineage, or following no chain given: not the schedule's.
    expect(scheduledChains([first, { ...scheduled, lineage: "7321/2" } as unknown as ChainIndex], 240_000)).toEqual([]);
    expect(scheduledChains([first, { ...scheduled, previousChain: "z" } as ChainIndex], 240_000)).toEqual([]);
  });
});

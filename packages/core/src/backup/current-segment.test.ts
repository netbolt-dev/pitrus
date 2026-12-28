import { describe, expect, it } from "vitest";

import { chainId, currentSegmentKey, segmentKey } from "../repository/layout.js";
import { lineage } from "../seams/engine.js";
import { AGENT, ChainBuilder, DATABASE, minute, minutes } from "./chains.test-support.js";
import { staleUploads } from "./current-segment.js";

const LINEAGE = lineage("1");
const a = chainId("a");
const b = chainId("b");

function upload(segment: string, chain: typeof a, number: number): string {
  return currentSegmentKey(AGENT, DATABASE, LINEAGE, segment, chain, number);
}

// Segment seg-000060 was written while the chain changed: uploads 1 and 2 under chain a's key, 3 and 4 under chain
// b's, then complete at minute 7 under b's key. Segment seg-000070 is the current one, at its first upload.
const chainA = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 60, 0).segment(60, 70, 6, 7, { encryptedWith: "b" });
const chainB = new ChainBuilder("b", { previous: "a" })
  .backup(60, 65, 6, 7)
  .segment(60, 70, 6, 7)
  .segment(70, 72, 7, 8, { upload: 1 });

const stored = [
  upload("seg-000060", a, 1),
  upload("seg-000060", a, 2),
  upload("seg-000060", b, 3),
  upload("seg-000060", b, 4),
  segmentKey(AGENT, DATABASE, LINEAGE, "seg-000060", b),
  upload("seg-000070", b, 1),
  segmentKey(AGENT, DATABASE, LINEAGE, "seg-000050", a),
  "agent-1/orders/log/1/someone-else.b.current-1",
];

// The complete segment seg-000060 was received by minute 7, but its listing was stored only at minute 180, three
// hours later, as uploads lagged behind.
const complete = segmentKey(AGENT, DATABASE, LINEAGE, "seg-000060", b);
const listedSince = new Map([[complete, minute(180)]]);

describe("staleUploads", () => {
  const chains = [chainA.build(), chainB.build()];
  const at = (now: number, grace = minutes(60)) => ({ now: minute(now), grace, listedSince });

  it("gives every upload of a complete segment, under both chain keys, once the grace period has passed", () => {
    expect(staleUploads(chains, stored, at(240))).toEqual([
      upload("seg-000060", a, 1),
      upload("seg-000060", a, 2),
      upload("seg-000060", b, 3),
      upload("seg-000060", b, 4),
    ]);
  });

  it("counts the grace period from the listing of the complete segment, not from its receipt", () => {
    expect(staleUploads(chains, stored, at(239))).toEqual([]);
    expect(staleUploads(chains, stored, at(68))).toEqual([]);
  });

  it("gives nothing for a complete segment the caller has not seen listed", () => {
    expect(staleUploads(chains, stored, { now: minute(1000), grace: 0, listedSince: new Map() })).toEqual([]);
  });

  it("keeps the uploads of the current segment, and what no index explains", () => {
    const stale = staleUploads(chains, stored, at(1000, 0));
    expect(stale).not.toContain(upload("seg-000070", b, 1));
    expect(stale).not.toContain("agent-1/orders/log/1/someone-else.b.current-1");
    expect(stale).not.toContain(complete);
  });

  it("never gives an upload that an index lists, such as the last one of a closed index", () => {
    // Chain a closed while the segment was current, listing its upload 2; chain b lists it complete.
    const closed = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 60, 0).segment(60, 66, 6, 7, { upload: 2 });
    const stale = staleUploads([closed.build(), chainB.build()], stored, at(1000, 0));
    expect(stale).not.toContain(upload("seg-000060", a, 2));
    expect(stale).toContain(upload("seg-000060", a, 1));
  });

  it("never gives a piece that an index lists, nor the whole upload it follows (docs/adr/0060)", () => {
    // Chain a closed while the segment was current, listing its upload 1 and the pieces 2 and 3 after it.
    const closed = new ChainBuilder("a")
      .backup(0, 5, 0, 2)
      .log(0, 60, 0)
      .segment(60, 66, 6, 7, { upload: 3, pieces: 2 });
    const stale = staleUploads([closed.build(), chainB.build()], stored, at(1000, 0));
    expect(stale).not.toContain(upload("seg-000060", a, 1));
    expect(stale).not.toContain(upload("seg-000060", a, 2));
    expect(stale).toContain(upload("seg-000060", b, 3));
  });
});

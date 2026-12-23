import { describe, expect, it } from "vitest";

import {
  comparePositions,
  formatLsn,
  parseLsn,
  parsePosition,
  parseWalFileName,
  positionsContinue,
  postgresLineage,
  postgresPosition,
  walFileName,
} from "./positions.js";

const SIXTEEN_MB = 16 * 1024 * 1024;
const LINEAGE = postgresLineage("7449133265405423652", 1);

describe("positions of PostgreSQL", () => {
  it("reads and writes LSNs as PostgreSQL 19 writes them", () => {
    expect(formatLsn(parseLsn("0/1A2B3C"))).toBe("0/001A2B3C");
    expect(formatLsn(parseLsn("ff/c"))).toBe("FF/0000000C");
    expect(parseLsn("1/0")).toBe(0x1_0000_0000n);
    expect(() => parseLsn("1/2/3")).toThrow();
    expect(() => formatLsn(-1n)).toThrow();
  });

  it("writes a position as its lineage and its LSN, and reads it back", () => {
    const position = postgresPosition(LINEAGE, 0x2_0000_0028n);
    expect(position).toBe("7449133265405423652/1/2/00000028");
    expect(parsePosition(position)).toEqual({
      systemIdentifier: "7449133265405423652",
      timeline: 1,
      lsn: 0x2_0000_0028n,
    });
    expect(() => parsePosition("7449133265405423652/0/2/00000028")).toThrow();
    expect(() => parsePosition("abc/1/2/00000028")).toThrow();
    expect(() => postgresLineage("7449133265405423652", 0)).toThrow();
  });

  it("orders positions of one lineage only", () => {
    const low = postgresPosition(LINEAGE, 0x100n);
    const high = postgresPosition(LINEAGE, 0x1_0000_0000n);
    expect(comparePositions(low, high)).toBe(-1);
    expect(comparePositions(high, low)).toBe(1);
    expect(comparePositions(low, low)).toBe(0);
    const other = postgresPosition(postgresLineage("7449133265405423652", 2), 0x100n);
    expect(() => comparePositions(low, other)).toThrow();
  });

  it("continues a segment only at the same position of the same lineage", () => {
    const end = postgresPosition(LINEAGE, 0x200_0000n);
    expect(positionsContinue(end, postgresPosition(LINEAGE, 0x200_0000n))).toBe(true);
    expect(positionsContinue(end, postgresPosition(LINEAGE, 0x300_0000n))).toBe(false);
    expect(positionsContinue(end, postgresPosition(postgresLineage("7449133265405423652", 2), 0x200_0000n))).toBe(
      false,
    );
  });

  it("names the WAL file of a position, and reads a name back", () => {
    expect(walFileName(1, 0n, SIXTEEN_MB)).toBe("000000010000000000000000");
    expect(walFileName(1, 0x3_0500_0028n, SIXTEEN_MB)).toBe("000000010000000300000005");
    expect(walFileName(2, 0x3_0500_0028n, 64 * 1024 * 1024)).toBe("000000020000000300000001");
    expect(parseWalFileName("000000010000000300000005", SIXTEEN_MB)).toEqual({ timeline: 1, start: 0x3_0500_0000n });
    expect(() => parseWalFileName("00000001000000030000000", SIXTEEN_MB)).toThrow();
  });
});

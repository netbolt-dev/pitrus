import { describe, expect, it } from "vitest";

import {
  CAPACITY_SCRIPT,
  describeCapacity,
  describeDiskUsage,
  diskUsage,
  parseCapacity,
  trialsAtOnce,
} from "./capacity.js";

const LINES = [
  "pitrus-capacity cores 8",
  "pitrus-capacity memory MemTotal 24576000",
  "pitrus-capacity memory MemAvailable 16384000",
  "pitrus-capacity memory SwapTotal 0",
  "pitrus-capacity memory SwapFree 0",
  "pitrus-capacity load 0.52 0.40 0.31",
  "pitrus-capacity disk 400000000 150000000 250000000",
];

describe("the capacity of the test server", () => {
  it("is read from the probe's lines, in bytes", () => {
    const capacity = parseCapacity(["some other line", ...LINES]);
    expect(capacity.cores).toBe(8);
    expect(capacity.memoryAvailable).toBe(16_384_000 * 1024);
    expect(capacity.load).toEqual([0.52, 0.4, 0.31]);
    expect(capacity.diskAvailable).toBe(250_000_000 * 1024);
  });

  it("names what the probe did not tell", () => {
    expect(() => parseCapacity(LINES.filter((line) => !line.includes(" disk ")))).toThrow(
      "The probe did not tell: diskTotal, diskUsed, diskAvailable.",
    );
  });

  it("gives how many trials it takes at once, and what bounds it", () => {
    // 15.6 GiB available: 9 by memory; 7.6 processors free: 7; 238 GiB: 43 by disk.
    expect(trialsAtOnce(parseCapacity(LINES))).toEqual({ trials: 7, limitedBy: "cores" });
    const small = LINES.map((line) => line.replace("MemAvailable 16384000", "MemAvailable 3000000"));
    expect(trialsAtOnce(parseCapacity(small))).toEqual({ trials: 1, limitedBy: "memory" });
    const full = LINES.map((line) =>
      line.replace("disk 400000000 150000000 250000000", "disk 40000000 30000000 10000000"),
    );
    expect(trialsAtOnce(parseCapacity(full))).toEqual({ trials: 0, limitedBy: "disk" });
    expect(describeCapacity(parseCapacity(LINES)).at(-1)).toContain(": 7, bounded by cores");
  });

  it("is probed from the processors, the memory and the file system of a volume", () => {
    expect(CAPACITY_SCRIPT).toContain("nproc");
    expect(CAPACITY_SCRIPT).toContain("/pitrus-probe");
  });

  it("reads Docker's use of the disk, by type, whatever Dokploy leaves out", () => {
    const rows = diskUsage([
      { Type: "Images", TotalCount: 41, Active: 12, Size: "18.2GB", Reclaimable: "11.5GB (63%)" },
      { Type: "Local Volumes", TotalCount: "80" },
      "not a row",
    ]);
    expect(describeDiskUsage(rows)).toEqual([
      "Docker Images: 41, 12 in use, 18.2GB, reclaimable 11.5GB (63%)",
      "Docker Local Volumes: 80, ? in use, ?, reclaimable ?",
    ]);
    expect(diskUsage({ unexpected: true })).toEqual([]);
  });
});

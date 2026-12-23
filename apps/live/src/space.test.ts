import { describe, expect, it } from "vitest";

import { parseSpaceReport, peakUsed, spaceProbeCompose, spaceProbeScript } from "./space.js";

describe("spaceProbeScript", () => {
  it("samples once without a period: the host, the disk, then each volume", () => {
    const script = spaceProbeScript({ image: "postgres:18", volumes: [{ label: "data", volume: "db-data" }] });
    expect(script).toContain("df -P -B1 /pitrus-probe");
    expect(script).toContain("du -s -B1 /pitrus-volumes/data");
    expect(script).not.toContain("while");
    expect(script.trimEnd().split("\n").slice(-2)).toEqual(["disk", "volumes"]);
  });

  it("samples the disk at its period and the volumes at theirs", () => {
    const script = spaceProbeScript({ image: "postgres:18", everySeconds: 5, volumeEverySeconds: 30 });
    expect(script).toContain("while :; do");
    expect(script).toContain("-ge 30 ]");
    expect(script).toContain("sleep 5");
  });

  it("refuses labels and volumes a line or a mount could misread", () => {
    expect(() => spaceProbeScript({ image: "i", volumes: [{ label: "Data", volume: "v" }] })).toThrow(/label/u);
    expect(() =>
      spaceProbeScript({
        image: "i",
        volumes: [
          { label: "a", volume: "v" },
          { label: "a", volume: "w" },
        ],
      }),
    ).toThrow(/label/u);
    expect(() => spaceProbeScript({ image: "i", volumes: [{ label: "a", volume: "../x" }] })).toThrow(/volume/u);
    expect(() => spaceProbeScript({ image: "i", everySeconds: 0 })).toThrow(/seconds/u);
    expect(() => spaceProbeScript({ image: "i", volumeEverySeconds: 5 })).toThrow(/once/u);
  });
});

describe("spaceProbeCompose", () => {
  it("mounts each volume read-only, as an external volume, and escapes the script for compose", () => {
    const file = spaceProbeCompose({ image: "postgres:18", volumes: [{ label: "data", volume: "db-data" }] });
    expect(file).toContain("      - data:/pitrus-volumes/data:ro");
    expect(file).toContain('    external: true\n    name: "db-data"');
    expect(file).toContain("      - probe:/pitrus-probe");
    // Compose would read a lone `$` as a variable of its own.
    const entrypoint = file.split("\n").find((line) => line.includes("entrypoint")) ?? "";
    expect(entrypoint).not.toMatch(/(?<!\$)\$(?!\$)/u);
  });
});

describe("parseSpaceReport", () => {
  it("reads the host, the disk and the volumes, and ignores any other line", () => {
    const report = parseSpaceReport([
      "pitrus-space host 4 8317231104",
      "some noise",
      "pitrus-space disk 1766200000 200000000000 50000000000 150000000000",
      "pitrus-space volume 1766200000 data 1234",
      "pitrus-space volume 1766200000 work ",
      "pitrus-space disk 1766200005 200000000000 60000000000 140000000000",
    ]);
    expect(report.host).toEqual({ cores: 4, memoryBytes: 8_317_231_104 });
    expect(report.disk.map((sample) => sample.availableBytes)).toEqual([150e9, 140e9]);
    expect(report.disk[0]?.at).toEqual(new Date(1_766_200_000_000));
    expect(report.volumes).toEqual([{ at: new Date(1_766_200_000_000), label: "data", bytes: 1234 }]);
    expect(peakUsed(report.disk)?.usedBytes).toBe(60e9);
    expect(peakUsed([])).toBeUndefined();
  });
});

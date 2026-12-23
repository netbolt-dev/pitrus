import { describe, expect, it } from "vitest";

import { accessRule, activationSettings, checkSettings, renderSettings } from "./settings.js";
import { capabilitiesOf, majorOf, releaseOf, supportsVersion } from "./versions.js";

describe("versions", () => {
  it("reads the major version of every way a version is written", () => {
    expect(majorOf("17")).toBe(17);
    expect(majorOf("17.4")).toBe(17);
    expect(majorOf("19beta1")).toBe(19);
    expect(majorOf("170004")).toBe(17);
    expect(releaseOf("170004")).toBe("17.4");
    expect(supportsVersion("15.12")).toBe(true);
    expect(supportsVersion("14.17")).toBe(false);
    expect(supportsVersion("20")).toBe(false);
  });

  it("takes incremental backups from PostgreSQL 17 on", () => {
    expect(capabilitiesOf(16).incrementalBackups).toBe(false);
    expect(capabilitiesOf(17).incrementalBackups).toBe(true);
  });
});

describe("settings", () => {
  it("summarizes the log for incremental backups from PostgreSQL 17 on", () => {
    const names = (major: number): string[] =>
      activationSettings(major, "/etc/pitrus/pg_hba.conf", "2GB").map((setting) => setting.name);
    expect(names(16)).toEqual(["hba_file", "max_slot_wal_keep_size"]);
    expect(names(17)).toEqual(["hba_file", "max_slot_wal_keep_size", "summarize_wal"]);
  });

  it("writes settings as arguments and as file lines, values quoted", () => {
    const settings = [
      { name: "hba_file", value: "/etc/pitrus/pg_hba.conf" },
      { name: "search_path", value: "it's" },
    ];
    expect(renderSettings(settings, "arguments")).toEqual({
      channel: "arguments",
      arguments: ["-c", "hba_file=/etc/pitrus/pg_hba.conf", "-c", "search_path=it's"],
    });
    const file = renderSettings(settings, "configuration-file");
    expect(file.channel === "configuration-file" && file.lines).toContain("search_path = 'it''s'");
    expect(() => renderSettings([{ name: "a;b", value: "x" }], "configuration-file")).toThrow();
    expect(() => renderSettings([{ name: "a", value: "x\ny = 1" }], "configuration-file")).toThrow();
    expect(() => {
      checkSettings([{ name: "A", value: "x" }]);
    }).toThrow();
  });

  it("opens to the agent's role replication and the database postgres only, from the container's networks", () => {
    const rule = accessRule("pitrus");
    const lines = rule.split("\n").filter((line) => line.length > 0 && !line.startsWith("#"));
    expect(lines.slice(0, 6).map((line) => line.split(/\s+/u).filter((field) => field !== "pitrus"))).toEqual([
      ["host", "replication", "samenet", "scram-sha-256"],
      ["host", "postgres", "samenet", "scram-sha-256"],
      ["host", "all", "all", "reject"],
      ["host", "replication", "all", "reject"],
      ["local", "all", "reject"],
      ["local", "replication", "reject"],
    ]);
    expect(lines.slice(6).join("\n")).not.toContain("pitrus");
    expect(rule).not.toMatch(/^host\s+replication\s+all\b/mu);
    expect(() => accessRule("Pitrus all")).toThrow();
  });
});

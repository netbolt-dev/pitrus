import { type RenderedSettings, UnreadableStartupError } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { restoredStartup, workingStartup } from "./startup.js";

function args(...items: string[]): RenderedSettings {
  return { channel: "arguments", arguments: items };
}

/** What `postgres` reads last for each setting, from a start-up and what is added after it. */
function lastSettings(items: readonly string[]): Map<string, string> {
  const settings = new Map<string, string>();
  for (let i = 0; i < items.length; i++) {
    const item = items[i] ?? "";
    const assignment = item === "-c" ? items[++i] : item.startsWith("--") ? item.slice(2) : undefined;
    if (assignment === undefined) continue;
    const equals = assignment.indexOf("=");
    settings.set(assignment.slice(0, equals).toLowerCase().replaceAll("-", "_"), assignment.slice(equals + 1));
  }
  return settings;
}

describe("workingStartup", () => {
  it("gives back the settings the restore left out of the arguments, the last of each, after the copy's own", () => {
    const original = args(
      "-c",
      "archive_mode=off",
      "-carchive_mode=on",
      "--archive-command=/bin/archive %p",
      "-B",
      "128MB",
      "-c",
      "shared_preload_libraries=pg_stat_statements,pg_cron",
      "-c",
      "max_logical_replication_workers=6",
      "-c",
      "synchronous_standby_names=standby",
      "-c",
      "restore_command=/bin/fetch %f %p",
      "-c",
      "work_mem=8MB",
    );
    expect(workingStartup(original)).toEqual(
      args(
        "-c",
        "archive_mode=on",
        "-c",
        "archive_command=/bin/archive %p",
        "-c",
        "shared_preload_libraries=pg_stat_statements,pg_cron",
        "-c",
        "max_logical_replication_workers=6",
      ),
    );
    const copy = restoredStartup(original, { image: "postgres:17", dataPath: "/var/lib/postgresql/data" });
    if (copy.channel !== "arguments") throw new Error("Another channel.");
    const working = workingStartup(original);
    if (working.channel !== "arguments") throw new Error("Another channel.");
    const read = lastSettings([...copy.arguments, ...working.arguments]);
    expect(read.get("archive_mode")).toBe("on");
    expect(read.get("shared_preload_libraries")).toBe("pg_stat_statements,pg_cron");
    expect(read.has("synchronous_standby_names")).toBe(false);
    expect(read.has("restore_command")).toBe(false);
    expect(read.get("work_mem")).toBe("8MB");
  });

  it("gives back nothing when the original sets none of them, and not a list of libraries by path", () => {
    expect(workingStartup(args())).toEqual(args());
    expect(workingStartup(args("postgres", "-c", "work_mem=8MB"))).toEqual(args());
    expect(workingStartup(args("-c", "shared_preload_libraries=/opt/lib/x.so"))).toEqual(args());
    expect(
      workingStartup({
        channel: "arguments",
        command: ["docker-entrypoint.sh", "postgres"],
        arguments: ["-c", "archive_mode=on"],
      }),
    ).toEqual(args("-c", "archive_mode=on"));
  });

  it("gives back the lines of a configuration file, quoted, by their names as PostgreSQL reads them", () => {
    const original: RenderedSettings = {
      channel: "configuration-file",
      lines: [
        "# archiving",
        "Archive_Mode = on",
        "archive_command = 'it''s /bin/archive %p'",
        "ssl_sni = on",
        "cron.launch_active_jobs = on",
      ],
    };
    expect(workingStartup(original)).toEqual({
      channel: "configuration-file",
      lines: ["archive_mode = 'on'", "archive_command = 'it''s /bin/archive %p'", "cron.launch_active_jobs = 'on'"],
    });
  });

  it("refuses what the restore refuses", () => {
    for (const original of [
      args("-D", "/elsewhere"),
      args("-c", "config_file=/etc/postgresql.conf"),
      args("not-an-option"),
      { channel: "arguments", command: ["/bin/sh", "-c", "postgres"], arguments: [] } satisfies RenderedSettings,
      { channel: "configuration-file", lines: ["include 'other.conf'"] } satisfies RenderedSettings,
    ]) {
      expect(() => workingStartup(original)).toThrow(UnreadableStartupError);
    }
  });
});

// The integration suite of the working settings of a repointed copy (docs/adr/0036), for one major version: the task
// gives a copy, its settings neutralized as a restore leaves them, the original's settings as it runs, disables its
// subscriptions, prints no value, and refuses, writing nothing, what the copy could not start with.

import type { DatabaseAccess } from "@pitrus/core";
import type { StartedTestContainer } from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Bench } from "./harness.js";

/** A value of the original's archive command that the task's output and the logs must never show. */
const ARCHIVE_MARKER = "pitrus-archive-marker";

/**
 * The settings a restore appends to a copy's postgresql.auto.conf (NEUTRALIZE_FUNCTION), appended here the same way:
 * ALTER SYSTEM refuses a setting of no loaded library on PostgreSQL 15, and refuses all where it is turned off.
 */
const NEUTRALIZED = [
  "archive_mode = 'off'",
  "archive_command = ''",
  "max_logical_replication_workers = 0",
  "synchronous_standby_names = ''",
  "pitrus.disabled_secret_commands = 'ssl_passphrase_command'",
];

export function defineWorkingSuite(major: number): void {
  describe(`the working settings of a repointed copy, PostgreSQL ${String(major)}`, () => {
    let bench: Bench;

    beforeAll(async () => {
      bench = await Bench.start(major);
    });

    afterAll(async () => {
      await bench.stop();
    });

    const access = (host: string): DatabaseAccess => ({ ...bench.main, host });

    /** A copy as a restore leaves it: neutralized, with a subscription enabled that no worker runs. */
    async function neutralizedCopy(alias: string, settings: readonly string[] = []): Promise<StartedTestContainer> {
      const copy = await bench.startDatabase(alias, undefined, settings);
      const file = `${await bench.sql(copy, "SHOW data_directory")}/postgresql.auto.conf`;
      const appended = await copy.exec(["sh", "-c", 'printf "%s\\n" "$@" >>"$0"', file, ...NEUTRALIZED], {
        user: "postgres",
      });
      if (appended.exitCode !== 0) throw new Error(`The copy was not neutralized:\n${appended.output}`);
      await bench.restart(copy);
      await bench.sql(
        copy,
        "CREATE SUBSCRIPTION feed CONNECTION 'host=original dbname=app' PUBLICATION everything " +
          "WITH (connect = false, slot_name = 'feed')",
      );
      await bench.sql(copy, "ALTER SUBSCRIPTION feed ENABLE");
      return copy;
    }

    it("gives the copy the original's settings as it runs, disables its subscriptions, and prints no value", async () => {
      const original = await bench.startDatabase("original", undefined, [
        "-c",
        "archive_mode=on",
        "-c",
        `archive_command=true ${ARCHIVE_MARKER}`,
        "-c",
        "shared_preload_libraries=pg_stat_statements",
      ]);
      await bench.sql(original, "ALTER SYSTEM SET max_logical_replication_workers = 6");
      await bench.sql(original, "ALTER SYSTEM SET synchronous_standby_names = 'standby'");
      await bench.restart(original);
      const copy = await neutralizedCopy("copy");

      const task = bench.engine.workingSettings(access("copy"), access("original"));
      const result = await bench.runTask(task);
      expect(result.code, result.output).toBe(0);
      const report = bench.engine.readWorkingSettings(result.output.split("\n"));
      expect(report.refused).toEqual([]);
      expect([...report.givenBack].sort()).toEqual([
        "archive_command",
        "archive_library",
        "archive_mode",
        "max_logical_replication_workers",
        "shared_preload_libraries",
      ]);
      expect(report.keptOff).toEqual([
        { setting: "synchronous_standby_names", reason: "waits-for-standbys" },
        { setting: "ssl_passphrase_command", reason: "gives-secret-by-command" },
      ]);
      expect(report.subscriptionsDisabled).toEqual([{ database: "app", subscription: "feed" }]);
      expect(result.output).not.toContain(ARCHIVE_MARKER);

      // Nothing reloaded: the settings take effect when the copy restarts.
      expect(await bench.sql(copy, "SHOW archive_mode")).toBe("off");
      await bench.restart(copy);
      expect(await bench.sql(copy, "SHOW archive_mode")).toBe("on");
      expect(await bench.sql(copy, "SHOW archive_command")).toBe(`true ${ARCHIVE_MARKER}`);
      expect(await bench.sql(copy, "SHOW max_logical_replication_workers")).toBe("6");
      expect(await bench.sql(copy, "SHOW shared_preload_libraries")).toBe("pg_stat_statements");
      expect(await bench.sql(copy, "SHOW synchronous_standby_names")).toBe("");
      expect(await bench.sql(copy, "SELECT current_setting('pitrus.disabled_secret_commands', true)")).toBe(
        "ssl_passphrase_command",
      );
      expect(await bench.sql(copy, "SELECT subenabled FROM pg_subscription WHERE subname = 'feed'")).toBe("f");
      expect(bench.log.join("\n")).not.toContain(`ALTER SYSTEM SET archive_command = 'true ${ARCHIVE_MARKER}'`);

      // Again: what is done stays, and a second run finds no subscription left to disable.
      const again = await bench.runTask(task);
      expect(again.code, again.output).toBe(0);
      expect(bench.engine.readWorkingSettings(again.output.split("\n")).subscriptionsDisabled).toEqual([]);
    });

    it("refuses, writing nothing, a library given by a path", async () => {
      const original = await bench.startDatabase("original-path");
      const library = await bench.sql(original, "SELECT setting FROM pg_config WHERE name = 'PKGLIBDIR'");
      await bench.sql(original, `ALTER SYSTEM SET shared_preload_libraries = '${library}/pg_stat_statements'`);
      await bench.restart(original);
      const copy = await neutralizedCopy("copy-path");
      const result = await bench.runTask(bench.engine.workingSettings(access("copy-path"), access("original-path")));
      expect(result.code).toBe(1);
      expect(bench.engine.readWorkingSettings(result.output.split("\n")).refused).toEqual([
        { code: "library-by-path", name: `${library}/pg_stat_statements` },
      ]);
      expect(
        await bench.sql(copy, "SELECT count(*) FROM pg_file_settings WHERE name = 'archive_mode' AND setting = 'on'"),
      ).toBe("0");
      expect(await bench.sql(copy, "SELECT subenabled FROM pg_subscription WHERE subname = 'feed'")).toBe("t");
    });

    it.runIf(major >= 17)("refuses, writing nothing, a copy whose settings files are locked", async () => {
      await bench.startDatabase("original-locked", undefined, ["-c", "archive_mode=on"]);
      const copy = await neutralizedCopy("copy-locked", ["-c", "allow_alter_system=off"]);
      const result = await bench.runTask(
        bench.engine.workingSettings(access("copy-locked"), access("original-locked")),
      );
      expect(result.code).toBe(1);
      expect(bench.engine.readWorkingSettings(result.output.split("\n")).refused).toEqual([
        { code: "settings-locked" },
      ]);
      expect(await bench.sql(copy, "SELECT subenabled FROM pg_subscription WHERE subname = 'feed'")).toBe("t");
    });
  });
}

// The copy back on a TimescaleDB before 2.26, whose loader refuses to create the extension again in a session that
// loaded it (docs/adr/0029, second amendment of 2026-12-23): into a database that holds the extension, where the copy's
// session loads it, and into one that does not. The suite of the latest release is test/postgres-17-timescaledb.
import type { DatabaseAccess } from "@pitrus/core";
import type { StartedTestContainer } from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Bench } from "./harness.js";
import { TIMESCALEDB_OLD_LOADER_IMAGE } from "./images.js";

/** Four chunks of a day, the first two compressed, their aggregate by day, and a job, first due tomorrow. */
const RESTORED = [
  "CREATE TABLE conditions (time timestamptz NOT NULL, device int NOT NULL, temperature int NOT NULL)",
  "SELECT create_hypertable('conditions', by_range('time', INTERVAL '1 day'))",
  "INSERT INTO conditions SELECT t, d, d FROM generate_series('2026-01-01 00:00+00'::timestamptz, " +
    "'2026-01-04 23:00+00', INTERVAL '1 hour') t, generate_series(1, 3) d",
  "ALTER TABLE conditions SET (timescaledb.enable_columnstore, timescaledb.segmentby = 'device', " +
    "timescaledb.orderby = 'time DESC')",
  "SELECT count(compress_chunk(c)) FROM show_chunks('conditions', older_than => '2026-01-03 00:00+00'::timestamptz) c",
  "CREATE MATERIALIZED VIEW conditions_daily WITH (timescaledb.continuous) AS " +
    "SELECT time_bucket('1 day', time) AS day, device, count(*) AS readings FROM conditions GROUP BY 1, 2 WITH NO DATA",
  "CALL refresh_continuous_aggregate('conditions_daily', NULL, NULL)",
  "SELECT add_retention_policy('conditions', drop_after => INTERVAL '100 years', " +
    "initial_start => now() + INTERVAL '1 day')",
];

/** The version, the chunks and how many are compressed, the rows, the aggregate's, and the jobs of a person. */
const CONTENT =
  "SELECT (SELECT extversion FROM pg_extension WHERE extname = 'timescaledb') || ' ' || " +
  "(SELECT count(*) || '/' || count(*) FILTER (WHERE is_compressed) FROM timescaledb_information.chunks " +
  "WHERE hypertable_name = 'conditions') || ' ' || " +
  "(SELECT count(*) || '/' || sum(temperature) FROM conditions) || ' ' || " +
  "(SELECT count(*) || '/' || sum(readings) FROM conditions_daily) || ' ' || " +
  "(SELECT string_agg(proc_name, ',') FROM timescaledb_information.jobs WHERE job_id >= 1000)";
const EXPECTED = "2.25.2 4/2 288/576 12/288 policy_retention";

describe("the copy back on PostgreSQL 17 with TimescaleDB before 2.26", () => {
  let bench: Bench;
  let original: StartedTestContainer;
  let restored: StartedTestContainer;

  beforeAll(async () => {
    bench = await Bench.start(17, {
      reference: TIMESCALEDB_OLD_LOADER_IMAGE,
      environment: { TIMESCALEDB_TELEMETRY: "off" },
    });
    // The image's own start creates the extension in the databases of both.
    [original, restored] = await Promise.all([
      bench.startDatabase("original"),
      bench.startDatabase("restored", undefined, ["-c", "timescaledb.max_background_workers=0"]),
    ]);
    for (const statement of RESTORED) await bench.sql(restored, statement);
    expect(await bench.sql(restored, CONTENT)).toBe(EXPECTED);
  }, 600_000);

  afterAll(async () => {
    await bench.stop();
  }, 300_000);

  async function copyBack(): Promise<void> {
    const main: DatabaseAccess = { ...bench.main, host: "original" };
    const access: DatabaseAccess = { ...main, host: "restored" };
    const check = await bench.runTaskOrFail(
      bench.engine.copyBackCheck(access, main, await bench.newWorkFolder("check")),
    );
    const { removedDigest } = bench.engine.readCopyBackCheck([check]);
    for (const task of bench.engine.copyBack(access, main, { removedDigest })) await bench.runTaskOrFail(task);
  }

  /** The original holds the restored content, takes rows, and keeps no setting of the copy's session. */
  async function expectCopied(): Promise<void> {
    expect(await bench.sql(original, CONTENT)).toBe(EXPECTED);
    expect(
      await bench.sql(
        original,
        "BEGIN; INSERT INTO conditions VALUES ('2026-02-01 00:00+00', 9, 9), ('2026-01-01 00:30+00', 9, 9); " +
          "SELECT count(*) FROM conditions WHERE device = 9; ROLLBACK",
      ),
    ).toBe("2");
    for (const setting of ["timescaledb.restoring", "timescaledb.disable_load"]) {
      expect(await bench.sql(original, `SHOW ${setting}`), setting).toBe("off");
    }
    expect(await bench.sql(original, "SELECT count(*) FROM pg_db_role_setting")).toBe("0");
  }

  it("copies back into a database that holds TimescaleDB, which the copy's session loads", async () => {
    // The loader of this image refuses what the copy does, in a session its first statement made load the extension:
    // with a later one, this test would prove nothing.
    await expect(
      bench.sql(original, "BEGIN; DROP EXTENSION timescaledb CASCADE; CREATE EXTENSION timescaledb; COMMIT"),
    ).rejects.toThrow("has already been loaded with another version");
    await bench.sql(original, "CREATE TABLE later (time timestamptz NOT NULL)");
    await bench.sql(original, "SELECT create_hypertable('later', by_range('time'))");
    await copyBack();
    await expectCopied();
    expect(await bench.sql(original, "SELECT to_regclass('public.later') IS NULL")).toBe("t");
  });

  it("copies back into a database without TimescaleDB, which the loader loads with the copy", async () => {
    await bench.sql(original, "DROP EXTENSION IF EXISTS timescaledb CASCADE");
    await copyBack();
    await expectCopied();
  });
});

// The integration suite of PostgreSQL 17 on the TimescaleDB image: a hypertable's chunks, compressed or not, its
// continuous aggregate and its jobs come back in every restored database, whose scheduler runs none of them, and in
// the original after a copy back, whose scheduler runs them again. Then, on databases of their own, the versions of
// TimescaleDB the check of a copy back reports, and the statement it gives to update them.
import { type DatabaseAccess, ProcedureRefusedError, requireCopyable } from "@pitrus/core";
import type { StartedTestContainer } from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Bench, type BenchImage, sleep } from "./harness.js";
import { TIMESCALEDB_IMAGE } from "./images.js";
import { defineVersionSuite } from "./suite.js";

/** The background workers of TimescaleDB that run the jobs of the database connected to: one, or none. */
const SCHEDULERS =
  "SELECT count(*) FROM pg_stat_activity " +
  "WHERE backend_type = 'TimescaleDB Background Worker Scheduler' AND datname = current_database()";

/** Two rows written, one into a chunk of its own and one into a compressed chunk, read back, then rolled back. */
const WRITE =
  "BEGIN; INSERT INTO conditions VALUES ('2026-02-01 00:00+00', 1, 1), ('2026-01-02 00:30+00', 1, 1); " +
  "SELECT count(*) FROM conditions WHERE temperature = 1; ROLLBACK";

/** Waits until a query gives an answer, and fails with the last one past a minute. */
async function until(bench: Bench, database: StartedTestContainer, sql: string, wanted: string): Promise<void> {
  let answer = "";
  for (let attempt = 0; attempt < 120; attempt++) {
    answer = await bench.sql(database, sql);
    if (answer === wanted) return;
    await sleep(500);
  }
  expect(answer, sql).toBe(wanted);
}

const IMAGE: BenchImage = {
  reference: TIMESCALEDB_IMAGE,
  // The image's start writes the library into the configuration file, which a setting at start-up beats.
  preload: ["timescaledb"],
  // No report to Timescale from a test: the image's start then writes telemetry off and unschedules its job.
  environment: { TIMESCALEDB_TELEMETRY: "off" },
};

defineVersionSuite(17, {
  name: "TimescaleDB",
  ...IMAGE,
  extension: {
    // The image's own start creates the extension in the database it creates. Ten chunks of a day, the first five
    // compressed into the columnstore; a continuous aggregate by day, refreshed; and a job of each policy, first due
    // tomorrow: the source runs none of them during the suite, and none would change what the check reads.
    setup: [
      "CREATE EXTENSION IF NOT EXISTS timescaledb",
      "CREATE TABLE conditions (time timestamptz NOT NULL, device int NOT NULL, temperature double precision NOT NULL)",
      "SELECT create_hypertable('conditions', by_range('time', INTERVAL '1 day'))",
      "CREATE INDEX conditions_device_time ON conditions (device, time DESC)",
      "INSERT INTO conditions SELECT t, d, 20 + d + extract(hour FROM t) / 10 " +
        "FROM generate_series('2026-01-01 00:00+00'::timestamptz, '2026-01-10 23:00+00', INTERVAL '1 hour') t, " +
        "generate_series(1, 3) d",
      "ALTER TABLE conditions SET (timescaledb.enable_columnstore, timescaledb.segmentby = 'device', " +
        "timescaledb.orderby = 'time DESC')",
      "SELECT count(compress_chunk(c)) FROM show_chunks('conditions', older_than => '2026-01-06 00:00+00'::timestamptz) c",
      "CREATE MATERIALIZED VIEW conditions_daily WITH (timescaledb.continuous) AS " +
        "SELECT time_bucket('1 day', time) AS day, device, avg(temperature) AS mean, count(*) AS readings " +
        "FROM conditions GROUP BY 1, 2 WITH NO DATA",
      "CALL refresh_continuous_aggregate('conditions_daily', NULL, NULL)",
      "CALL add_columnstore_policy('conditions', after => INTERVAL '100 years', initial_start => now() + INTERVAL '1 day')",
      "SELECT add_retention_policy('conditions', drop_after => INTERVAL '100 years', " +
        "initial_start => now() + INTERVAL '1 day')",
      "SELECT add_continuous_aggregate_policy('conditions_daily', start_offset => NULL, end_offset => INTERVAL '1 hour', " +
        "schedule_interval => INTERVAL '1 day', initial_start => now() + INTERVAL '1 day')",
    ],
    // The chunks, and how many are compressed; the rows of one device over five days, which the chunks' time and the
    // indexes of the compressed chunks and of the others answer; all the rows; the aggregate's; and the jobs.
    check:
      "SELECT (SELECT extversion FROM pg_extension WHERE extname = 'timescaledb') || ' ' || " +
      "(SELECT count(*) || '/' || count(*) FILTER (WHERE is_compressed) FROM timescaledb_information.chunks " +
      "WHERE hypertable_name = 'conditions') || ' ' || " +
      "(SELECT count(*) || '/' || round(sum(temperature)::numeric, 1) FROM conditions " +
      "WHERE device = 2 AND time >= '2026-01-03 00:00+00' AND time < '2026-01-08 00:00+00') || ' ' || " +
      "(SELECT count(*) || '/' || round(sum(temperature)::numeric, 1) FROM conditions) || ' ' || " +
      "(SELECT count(*) || '/' || sum(readings) || '/' || round(sum(mean * readings)::numeric, 1) " +
      "FROM conditions_daily) || ' ' || " +
      "(SELECT string_agg(proc_name || ' ' || schedule_interval, ',' ORDER BY proc_name) " +
      "FROM timescaledb_information.jobs WHERE hypertable_name IN ('conditions', 'conditions_daily'))",
    expected: new RegExp(
      "^\\d+\\.\\d+\\.\\d+ 10/5 120/2778\\.0 720/16668\\.0 30/720/16668\\.0 policy_compression 12:00:00," +
        "policy_refresh_continuous_aggregate 1 day,policy_retention 1 day$",
      "u",
    ),
    restored: async (bench, restored, source) => {
      // The jobs came back, but no scheduler runs them in the restored database, where the source runs one.
      expect(await bench.sql(source, SCHEDULERS)).toBe("1");
      expect(await bench.sql(restored, "SHOW timescaledb.max_background_workers")).toBe("0");
      expect(await bench.sql(restored, SCHEDULERS)).toBe("0");
      expect(await bench.sql(restored, WRITE)).toBe("2");
    },
    copiedBack: async (bench, original, since) => {
      // Neither the database nor a new session is left in TimescaleDB's restoring mode, and rows go in again.
      expect(await bench.sql(original, "SHOW timescaledb.restoring")).toBe("off");
      expect(
        await bench.sql(
          original,
          "SELECT count(*) FROM pg_db_role_setting, unnest(setconfig) AS setting " +
            "WHERE setting LIKE 'timescaledb.restoring=%'",
        ),
      ).toBe("0");
      expect(await bench.sql(original, WRITE)).toBe("2");
      // The scheduler runs the database's jobs again, each at once: TimescaleDB's dump keeps the jobs, not their runs.
      await until(bench, original, SCHEDULERS, "1");
      await until(
        bench,
        original,
        "SELECT count(*) FROM timescaledb_information.job_stats " +
          `WHERE job_id >= 1000 AND last_run_started_at > '${since}'::timestamptz`,
        "3",
      );
    },
  },
});

describe("the versions of TimescaleDB at the check of a copy back", () => {
  let bench: Bench;
  let original: StartedTestContainer;
  let restored: StartedTestContainer;
  let originalAccess: DatabaseAccess;
  let restoredAccess: DatabaseAccess;
  /** The version the image creates, and the latest before it, whose library and script the image still holds. */
  let created: string;
  let older: string;

  const HELD = "SELECT extversion FROM pg_extension WHERE extname = 'timescaledb'";

  async function check() {
    const task = bench.engine.copyBackCheck(restoredAccess, originalAccess, await bench.newWorkFolder("versions"));
    return bench.engine.readCopyBackCheck([await bench.runTaskOrFail(task)]);
  }

  beforeAll(async () => {
    bench = await Bench.start(17, IMAGE);
    [original, restored] = await Promise.all([
      bench.startDatabase("versions-original"),
      bench.startDatabase("versions-restored"),
    ]);
    originalAccess = { host: "versions-original", port: 5432, account: "app", password: bench.mainPassword };
    restoredAccess = { ...originalAccess, host: "versions-restored" };
    created = await bench.sql(original, HELD);
    older = await bench.sql(
      original,
      "SELECT v.version FROM pg_available_extension_versions v JOIN pg_available_extensions e USING (name) " +
        "WHERE name = 'timescaledb' AND v.version ~ '^[0-9.]+$' AND v.version <> e.default_version " +
        "ORDER BY string_to_array(v.version, '.')::int[] DESC LIMIT 1",
    );
  }, 600_000);

  afterAll(async () => {
    await bench.stop();
  }, 600_000);

  it("reports none where both sides hold the version the original's image creates", async () => {
    expect(await bench.sql(original, HELD, undefined, "postgres")).toBe(created);
    const found = await check();
    expect(found.addOnVersions).toBeUndefined();
    requireCopyable(found);
  });

  it("blocks another version on either side, in postgres too, until the statement it gives updated it", async () => {
    // An image updated without its extension: in both databases of the restored one, and in one of the original's.
    const outdated = [
      [restored, "app"],
      [restored, "postgres"],
      [original, "postgres"],
    ] as const;
    for (const [container, database] of outdated) {
      await bench.sql(container, "DROP EXTENSION timescaledb CASCADE", undefined, database);
      await bench.sql(container, `CREATE EXTENSION timescaledb VERSION '${older}'`, undefined, database);
    }
    const found = await check();
    expect(found.addOnVersions).toEqual({
      name: "TimescaleDB",
      created,
      update: "ALTER EXTENSION timescaledb UPDATE",
      databases: [
        { name: "app", restored: older, original: created },
        { name: "postgres", restored: older, original: older },
      ],
    });
    expect(() => {
      requireCopyable(found);
    }).toThrow(ProcedureRefusedError);
    // The copy still refuses them, and changes nothing.
    for (const task of bench.engine.copyBack(restoredAccess, originalAccess, { removedDigest: found.removedDigest })) {
      const result = await bench.runTask(task);
      expect(result.code).toBe(1);
      expect(result.output).toContain(`Refused: database app holds TimescaleDB ${older} in the restored database`);
    }
    for (const [container, database] of outdated) {
      await bench.sql(container, found.addOnVersions?.update ?? "", undefined, database);
    }
    const updated = await check();
    expect(updated.addOnVersions).toBeUndefined();
    requireCopyable(updated);
    for (const task of bench.engine.copyBack(restoredAccess, originalAccess, {
      removedDigest: updated.removedDigest,
    })) {
      await bench.runTaskOrFail(task);
    }
    expect(await bench.sql(original, HELD, undefined, "postgres")).toBe(created);
  });
});

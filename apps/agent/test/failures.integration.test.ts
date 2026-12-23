// The failures the agent alerts on, proven in Docker in minutes rather than on the test Dokploy (S27;
// docs/adr/0023, docs/adr/0031): the agent in a process of its own against PostgreSQL 18 and Garage, its delays
// taken short through its settings. While all goes well, nothing but heartbeats; then a database stopped, its
// replication refused (capture and full backup failing, the full backup overdue), the storage cut off (uploads failing
// and late, the heartbeat stopped), and log held past the threshold. Last, the agent stopped as a full backup starts
// exits within the grace period of its service, as each of its stops must. What only the interface sees (a silent agent, a
// damaged repository, a start-up the engine cannot read) and Dokploy's part stay in the monitoring trial.

import { afterAll, beforeAll, describe, expect, it, onTestFailed } from "vitest";

import { Bench, eventually, sleep } from "./bench.js";

const MAJOR = 18;
const MIB = 1024 * 1024;
/** The stop grace period of the agent's service (`AGENT_STOP_GRACE_PERIOD`), after which Docker kills it. */
const GRACE_MS = 60_000;

/** The delays of a trial, through the agent's settings: a full backup due every two minutes, overdue after one. */
const DELAYS = {
  PITRUS_DELAY_FAILURE_ALERT: "30s",
  PITRUS_DELAY_STARTUP_GRACE: "30s",
  PITRUS_DELAY_UPLOAD_LAG: "1m",
  PITRUS_FULL_BACKUP_EVERY: "2m",
};

describe(`the agent's failures on PostgreSQL ${String(MAJOR)}`, () => {
  let bench: Bench;

  beforeAll(async () => {
    bench = await Bench.start(MAJOR);
    // Room for the log the test makes the database hold, without dropping it.
    await bench.startSource(["-c", "max_slot_wal_keep_size=1GB"]);
    await bench.sql("CREATE TABLE rows (id bigserial PRIMARY KEY, at timestamptz NOT NULL)");
  });

  afterAll(async () => {
    await bench.stop();
  });

  it("alerts on each failure it sees, and on nothing while all goes well", { timeout: 1_500_000 }, async () => {
    const report: string[] = [];
    onTestFailed(() => {
      console.log(report.join("\n"));
      console.log(bench.lines.slice(-200).join("\n"));
    });
    const received = bench.receiver.received;
    const kinds = (since: number): string[] => received.alerts.slice(since).map((alert) => alert.kind);
    const alerted = (since: number, wanted: readonly string[], timeoutMs: number): Promise<void> =>
      eventually(
        () => Promise.resolve(wanted.every((kind) => kinds(since).includes(kind))),
        `the alerts ${wanted.join(", ")}`,
        timeoutMs,
        1000,
      );
    const phase = async (name: string, run: (since: number) => Promise<void>): Promise<void> => {
      const started = Date.now();
      const since = received.alerts.length;
      await run(since);
      report.push(
        `${name}: ${String(Math.round((Date.now() - started) / 1000))} s, alerts: ${kinds(since).join(", ") || "none"}`,
      );
    };
    // A full backup done since a time: the failures of the full backup are over, and alert again when they come back.
    const fullBackupSince = (since: Date): Promise<void> =>
      eventually(
        async () =>
          (await bench.chains()).some((chain) =>
            chain.backups.some((backup) => backup.kind === "full" && backup.times.end >= since),
          ),
        "a full backup",
        360_000,
        2000,
      );
    const segments = async (count: number): Promise<void> => {
      for (let i = 0; i < count; i++) {
        await bench.write(1);
        await bench.sql("SELECT pg_switch_wal()");
      }
    };

    await phase("Quiet", async (since) => {
      bench.startAgent(false, DELAYS);
      await eventually(async () => (await bench.chains()).some((chain) => chain.backups.length > 0), "a backup");
      await bench.restorable(await bench.write());
      // Longer than the failure's delay and the grace at start-up.
      for (let i = 0; i < 5; i++) {
        await bench.write(1);
        await sleep(10_000);
      }
      expect(kinds(since), "alerts while all goes well").toEqual([]);
      expect(received.heartbeats).toBeGreaterThan(5);
    });

    await phase("Database stopped", async (since) => {
      await bench.stopSource();
      await alerted(since, ["database-unreachable"], 180_000);
      await bench.resumeSource();
      const back = new Date();
      await bench.restorable(await bench.write(), 240_000);
      // Its full backup, due while it was stopped, failed: one that succeeds ends that failure.
      await fullBackupSince(back);
    });

    await phase("Replication refused", async (since) => {
      await bench.sql(
        "ALTER ROLE pitrus NOREPLICATION; " +
          "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_replication WHERE usename = 'pitrus'",
      );
      await alerted(since, ["capture-failing", "backup-failing", "backup-overdue"], 360_000);
      await bench.sql("ALTER ROLE pitrus REPLICATION");
      const back = new Date();
      await bench.restorable(await bench.write(), 240_000);
      await fullBackupSince(back);
    });

    await phase("Storage cut off", async (since) => {
      bench.gate.block();
      await segments(2);
      // A heartbeat on its way when the storage went may still land; none after.
      await sleep(10_000);
      const beats = received.heartbeats;
      await alerted(since, ["upload-failing", "upload-lag"], 240_000);
      expect(received.heartbeats, "heartbeats while the agent cannot write its state").toBe(beats);
      bench.gate.open();
      await eventually(() => Promise.resolve(received.heartbeats > beats), "the heartbeat to come back", 120_000);
      await bench.restorable(await bench.write(), 360_000);
    });

    await phase("Log held", async (since) => {
      expect(await bench.stopAgentWithin(GRACE_MS)).toBe(0);
      await bench.sql(
        `SELECT count(pg_logical_emit_message(false, 'pitrus-test', repeat('x', ${String(MIB)}))) ` +
          "FROM generate_series(1, 160)",
      );
      bench.startAgent(false, { ...DELAYS, PITRUS_TEST_RETAINED_LOG_WARNING: String(32 * MIB) });
      await alerted(since, ["log-retained"], 120_000);
      await bench.restorable(await bench.write(), 240_000);
    });

    // A full backup is due every two minutes: the agent is stopped as soon as one starts, before pg_basebackup has
    // started or while it runs, and must exit within the grace period all the same (engine-postgres, backup.ts).
    await phase("Stopped during a full backup", async () => {
      const from = bench.lines.length;
      await eventually(
        () =>
          Promise.resolve(
            bench.lines
              .slice(from)
              .some((line) => line.includes('"message":"Backup starts"') && line.includes('"kind":"full"')),
          ),
        "a full backup to start",
        240_000,
        100,
      );
      expect(await bench.stopAgentWithin(GRACE_MS), "the agent stopped during a full backup").toBe(0);
    });

    console.log(report.join("\n"));
    // No log lost nor gap: every failure was one the agent saw, and none broke a chain.
    expect(kinds(0).filter((kind) => kind === "log-gap" || kind === "log-lost")).toEqual([]);
    const secrets = bench.secrets;
    expect(bench.lines.filter((line) => secrets.some((secret) => line.includes(secret)))).toEqual([]);
  });
});

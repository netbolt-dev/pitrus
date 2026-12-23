// The agent against one major version of PostgreSQL, from the start of protection to abandonment, in one bench: the
// criteria of its step (S09). Each stage waits for the restore window, read from the bucket as a
// restore would read it, to reach the last change written.

import { afterAll, beforeAll, describe, expect, it, onTestFailed } from "vitest";

import type { ChainIndex } from "@pitrus/core";
import { parsePosition } from "@pitrus/engine-postgres";

import { Bench, eventually, sleep } from "./bench.js";
import { EARLIER_RELEASES, POSTGRES_IMAGES } from "./images.js";

/** How long the database keeps log for an absent agent: small, so that a test fills it in seconds. */
const MAX_SLOT_WAL_KEEP_SIZE = "64MB";

/** Whether a chain lists the log up to a position (a segment, complete or not, ends there), with what it lists last. */
function reach(chain: ChainIndex | undefined, lsn: bigint): { reaches: boolean; lsn: string; last: unknown } {
  const last = chain?.segments.slice(-3).map((segment) => ({ end: segment.end, complete: segment.complete }));
  const reaches = (chain?.segments ?? []).some((segment) => parsePosition(segment.end).lsn >= lsn);
  return { reaches, lsn: lsn.toString(16), last };
}

export function agentSuite(major: number): void {
  describe(`the agent on PostgreSQL ${String(major)}`, () => {
    let bench: Bench;

    /** An earlier release of the major version, which the source starts on, then leaves by a minor upgrade. */
    const earlier = EARLIER_RELEASES[major];

    beforeAll(async () => {
      bench = await Bench.start(major);
      await bench.startSource(
        ["-c", `max_slot_wal_keep_size=${MAX_SLOT_WAL_KEEP_SIZE}`],
        major,
        earlier === undefined ? {} : { image: earlier, keepData: true },
      );
      await bench.sql("CREATE TABLE rows (id bigserial PRIMARY KEY, at timestamptz NOT NULL)");
    });

    afterAll(async () => {
      await bench.stop();
    });

    const alerts = (): string[] => bench.receiver.received.alerts.map((alert) => alert.kind);

    it("protects the database through restarts, a kill, lost log and a new timeline, then releases it", async () => {
      onTestFailed(async () => {
        // What each chain's backups start at and what it lists first: where a gap would show.
        for (const chain of await bench.chains().catch(() => [])) {
          console.log(
            JSON.stringify({
              chain: chain.chain,
              closed: chain.closed,
              backups: chain.backups.map((backup) => [backup.start, backup.end]),
              first: chain.segments.slice(0, 3).map((segment) => [segment.start, segment.end, segment.complete]),
              last: chain.segments.slice(-2).map((segment) => [segment.start, segment.end, segment.complete]),
            }),
          );
        }
      });
      onTestFailed(() => {
        console.log(bench.lines.join("\n"));
        console.log(bench.databaseLog.join("").slice(-20_000));
      });

      // Protection starts: a full backup, then every change is restorable.
      bench.startAgent();
      await eventually(async () => (await bench.chains()).some((chain) => chain.backups.length > 0), "a backup");
      await bench.write(5);
      await bench.restorable(await bench.write());
      expect(bench.receiver.received.heartbeats).toBeGreaterThan(0);

      // A minor upgrade on the same data volume: the chain goes on through it, without a full backup, the incremental
      // backups taken on the new release, and the window holds together.
      if (earlier !== undefined) {
        const before = await bench.sql("SHOW server_version");
        await bench.write(3);
        expect(await bench.stopAgent()).toBe(0);
        await bench.upgradeSource(["-c", `max_slot_wal_keep_size=${MAX_SLOT_WAL_KEEP_SIZE}`]);
        expect(await bench.sql("SHOW server_version")).not.toBe(before);
        const since = bench.lines.length;
        const after = (): string[] => bench.lines.slice(since);
        bench.startAgent(false, { PITRUS_INCREMENTAL_BACKUP_EVERY: "1s" });
        await bench.write(3);
        // Two incremental backups: the first on the new release, the second chosen by a schedule that knows it.
        await eventually(
          () =>
            Promise.resolve(
              after().filter((line) => line.includes('"Backup done"') && line.includes('"kind":"incremental"'))
                .length >= 2,
            ),
          "two incremental backups after the upgrade",
          180_000,
        );
        expect(after().filter((line) => line.includes('"Backup starts"') && line.includes('"kind":"full"'))).toEqual(
          [],
        );
        const upgraded = await bench.restorable(await bench.write(3));
        expect(upgraded.ranges).toHaveLength(1);
        expect(await bench.chains()).toHaveLength(1);
        expect(await bench.stopAgent()).toBe(0);
        bench.startAgent();
      }

      // A restarted database raises no alert, and the log goes on.
      await bench.restartSource();
      await bench.restorable(await bench.write(3));
      expect(alerts()).toEqual([]);

      // Killed, the agent starts again without a gap: one chain, one range, the changes made while it was down.
      await bench.write(3);
      await bench.killAgent();
      await bench.write(3);
      bench.startAgent();
      let window = await bench.restorable(await bench.write(3));
      expect(window.ranges).toHaveLength(1);
      expect(await bench.chains()).toHaveLength(1);
      expect(alerts()).toEqual([]);

      // The storage stops answering: at the outbox's limit, the capture stops and the database holds its log, where the
      // receiver would fill the agent's volume. Once the storage answers again, the log goes on without a gap.
      await bench.stopAgent();
      bench.startAgent(false, { PITRUS_TEST_OUTBOX_LIMIT: "2" });
      await bench.restorable(await bench.write(1));
      const segments = async (count: number): Promise<void> => {
        for (let i = 0; i < count; i++) {
          await bench.write(1);
          await bench.sql("SELECT pg_switch_wal()");
        }
      };
      bench.gate.block();
      await segments(3);
      await eventually(
        () => Promise.resolve(bench.lines.some((line) => line.includes("The outbox is full"))),
        "a full outbox",
      );
      await eventually(
        async () =>
          (await bench.sql("SELECT count(*) FROM pg_replication_slots WHERE slot_name = 'pitrus' AND active")) === "0",
        "the capture to stop",
      );
      const spool = await bench.spool();
      const held = await bench.slotStart();
      await segments(2);
      await sleep(3000);
      expect(await bench.spool()).toEqual(spool);
      expect(await bench.slotStart()).toBe(held);
      bench.gate.open();
      // The window catches up through the outbox, the uploads in flight first waiting out their backoff (5 s at most
      // here) and the capture starting again from the log the database held: minutes on a loaded machine.
      window = await bench.restorable(await bench.write(3), 360_000);
      expect(window.ranges).toHaveLength(1);
      expect(await bench.chains()).toHaveLength(1);
      expect(alerts().filter((kind) => kind === "log-gap" || kind === "log-lost")).toEqual([]);
      await bench.stopAgent();
      // The uploads failed on purpose: their alerts, if the outage lasted, say nothing of what follows.
      bench.receiver.received.alerts.length = 0;
      bench.startAgent();

      // Past max_slot_wal_keep_size while the agent is down, the database drops the log it held: the agent alerts,
      // then starts a new chain at its next full backup.
      await bench.killAgent();
      await bench.sql("CREATE TABLE filler (data text)");
      await eventually(
        async () => {
          await bench.sql("INSERT INTO filler SELECT repeat(md5(i::text), 32) FROM generate_series(1, 20000) i");
          await bench.sql("SELECT pg_switch_wal()");
          await bench.sql("CHECKPOINT");
          return (await bench.slot()) === "lost";
        },
        "the slot to lose its log",
        180_000,
        0,
      );
      bench.startAgent();
      await eventually(() => Promise.resolve(alerts().includes("log-lost")), "the alert of lost log");
      await eventually(async () => (await bench.chains()).length === 2, "a second chain");
      window = await bench.restorable(await bench.write(3));
      expect(window.ranges).toHaveLength(2);
      expect(await bench.slot()).not.toBe("lost");

      // A new timeline, as out of a restore: the database starts as a standby, then is promoted. The chain of the
      // lineage that ended closes, a new one starts. What was written just before the switch stays restorable.
      const beforeSwitch = await bench.writtenTo(3);
      const dataDirectory = await bench.sql("SHOW data_directory");
      await bench.source?.exec(["touch", `${dataDirectory}/standby.signal`], { user: "postgres" });
      await bench.restartSource();
      await bench.sql("SELECT pg_promote()");
      await eventually(async () => (await bench.sql("SELECT pg_is_in_recovery()")) === "f", "the promotion");
      await bench.write(3);
      await eventually(async () => {
        const chains = await bench.chains();
        return chains.length === 3 && chains.filter((chain) => chain.closed).length === 2;
      }, "a third chain, the two before closed");
      window = await bench.restorable(await bench.write(3));
      expect(window.ranges.length).toBeGreaterThanOrEqual(2);
      expect(reach((await bench.chains())[1], beforeSwitch)).toMatchObject({ reaches: true });
      expect(alerts().filter((kind) => kind !== "log-lost")).toEqual([]);

      // One full backup only for the loss: it waits for the new capture, so its log holds together.
      expect(bench.lines.filter((line) => line.includes('"reason":"log-gap"'))).toHaveLength(1);

      // The repository holds no anomaly.
      const report = await bench.verify();
      expect(report.issues).toEqual([]);

      // A major upgrade: a new database of the next major version at the same address, a new system activated again.
      // PostgreSQL 19 has no next version among the images: a new system of the same version takes the same path.
      const beforeUpgrade = await bench.writtenTo(3);
      const upgraded = POSTGRES_IMAGES[major + 1] === undefined ? major : major + 1;
      await bench.replaceSource(upgraded, ["-c", `max_slot_wal_keep_size=${MAX_SLOT_WAL_KEEP_SIZE}`]);
      await bench.sql("CREATE TABLE rows (id bigserial PRIMARY KEY, at timestamptz NOT NULL)");
      await bench.write(3);
      await eventually(async () => {
        const chains = await bench.chains();
        return chains.length === 4 && chains.filter((chain) => chain.closed).length === 3;
      }, "a fourth chain, the three before closed");
      await bench.restorable(await bench.write(3));
      const chains = await bench.chains();
      expect(reach(chains[2], beforeUpgrade)).toMatchObject({ reaches: true });
      expect(chains[3]?.engine.version.split(".")[0]).toBe(String(upgraded));
      expect(alerts().filter((kind) => kind !== "log-lost")).toEqual([]);
      expect((await bench.verify()).issues).toEqual([]);

      // Each chain lists its log in order: no segment before one it lists earlier.
      const unordered = (await bench.chains()).filter((chain) =>
        chain.segments.some(
          (segment, i) =>
            i > 0 &&
            parsePosition(segment.start).lsn < parsePosition(chain.segments[i - 1]?.start ?? segment.start).lsn,
        ),
      );
      expect(unordered.map((chain) => chain.chain)).toEqual([]);

      // Stopped, then started with the database abandoned: its chains close, its slot goes.
      expect(await bench.stopAgent()).toBe(0);
      bench.startAgent(true);
      await eventually(async () => (await bench.state())?.released === true, "the state to say released");
      expect(await bench.slot()).toBe("none");
      expect((await bench.chains()).every((chain) => chain.closed)).toBe(true);
      await sleep(1000);
      expect(await bench.stopAgent()).toBe(0);

      // No line of the agent shows a secret of the test.
      const secrets = bench.secrets;
      expect(bench.lines.filter((line) => secrets.some((secret) => line.includes(secret)))).toEqual([]);
      // Nothing failed but what the test caused: the alert of lost log is the agent's only error.
      expect(
        bench.lines.filter((line) => line.includes('"level":"error"') && !line.includes('"kind":"log-lost"')),
      ).toEqual([]);
    });
  });
}

// The integration suite of one major version (docs/adr/0013-postgresql-engine.md): the engine contract against a real
// database, then restores to a minute as the prototype made them (architecture, section 5.5), from complete
// segments, from the current segment only, and to a quiet end of the log; a command setting placed in the source
// that never runs in a restored database; and, on an image that holds an extension, rows that use it, and what else
// the extension must show in a restored database and in the original after a copy back.

import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { join } from "node:path";

import {
  agentId,
  type BackupBounds,
  type BackupKind,
  type ChainIndex,
  chainId,
  type DatabaseAccess,
  databaseId,
  type JobTask,
  LineageEndedError,
  type LogCapture,
  parseDigest,
  type PublicKey,
  type RenderedSettings,
  type RestorePlan,
  restoreSource,
  Secret,
  type Segment,
  type StoredBackup,
  type StoredSegment,
} from "@pitrus/core";
import { engineContract, type EngineContractSubject } from "@pitrus/core/testing";
import type { StartedTestContainer } from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  DEFAULT_COMMIT_MARGIN_MS,
  DEFAULT_SLOT,
  parsePosition,
  PROBE_POSITION_SQL,
  PROBE_TIME_SQL,
} from "../src/index.js";
import { imageCheckTask } from "../src/tasks.js";
import { Bench, type BenchImage, dataMountPath, randomPassword, sleep } from "./harness.js";

/** A version of a segment the capture gave, kept in the bench's store. */
interface Recorded {
  readonly name: string;
  readonly start: Segment["start"];
  readonly end: Segment["end"];
  readonly lineage: Segment["lineage"];
  readonly complete: boolean;
  readonly received: Segment["received"];
  readonly changes: Segment["changes"];
  readonly path: string;
}

/** A backup the test took, kept in the bench's store. */
interface Taken {
  readonly bounds: BackupBounds;
  readonly path: string;
}

/** What a restore made: the restored database and what its tasks printed. */
interface Restored {
  readonly container: StartedTestContainer;
  readonly access: DatabaseAccess;
  readonly output: string;
  /** The tasks of the restore after the first start. */
  readonly after: readonly JobTask[];
}

const MINUTE = 60_000;
/** What the measure under load needs at least: readings of the clock and the position, and commits among them. */
const LOADED_READINGS = 500;
const LOADED_COMMITS = 10_000;
const COMMANDS_IN_CONF = `
# Placed by the test: settings that run commands, which a restored database must never run.
archive_mode = always
archive_command = 'mkdir -p /tmp/pitrus-archive && touch /tmp/pitrus-archive/conf-%f'
recovery_end_command = 'touch /tmp/pitrus-ran-recovery-end-conf'
ssl_passphrase_command = 'touch /tmp/pitrus-ran-passphrase-conf'
include_if_exists = 'pitrus-extra.conf'
`;
const COMMANDS_IN_EXTRA = "archive_cleanup_command = 'touch /tmp/pitrus-ran-cleanup-extra'\n";
const COMMANDS_BY_ALTER_SYSTEM = [
  "ALTER SYSTEM SET archive_command = 'mkdir -p /tmp/pitrus-archive && touch /tmp/pitrus-archive/auto-%f'",
  "ALTER SYSTEM SET recovery_end_command = 'touch /tmp/pitrus-ran-recovery-end-auto'",
];

/** The rows of `ticks` that match a condition, as a count, the last id and a digest of the ids. */
function fingerprintSql(where = "true"): string {
  return (
    "SELECT count(*) || ' ' || coalesce(max(id), 0) || ' ' || " +
    `md5(coalesce(string_agg(id::text, ',' ORDER BY id), '')) FROM ticks WHERE ${where}`
  );
}

/** The time before which every change is in what an agent uploaded: the end of the last segment's changes. */
function changesEnd(segments: readonly Recorded[]): number {
  return segments.at(-1)?.changes?.end.getTime() ?? 0;
}

/** Microseconds since 1970 of a time as pg_waldump prints it in UTC, "2026-12-19 10:29:00.123456". */
function waldumpMicroseconds(text: string): bigint {
  const [whole, fraction = ""] = text.split(".");
  return BigInt(Date.parse(`${whole?.replace(" ", "T") ?? ""}Z`)) * 1000n + BigInt(fraction.padEnd(6, "0"));
}

/** A digest that stands for those of an index: the computations of the core never read it. */
const DIGEST = parseDigest(`sha256:${"ab".repeat(32)}`);

function timestamp(date: Date): string {
  return `'${date.toISOString()}'::timestamptz`;
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** An image the suite runs in place of the official Debian one of its version. */
export interface SuiteImage extends BenchImage {
  readonly name: string;
  /**
   * An extension the image holds: what the source runs before its first backup, to create the extension and rows that
   * use it, one transaction per statement given; and a query that needs the extension, run with sequential scans off
   * so that the indexes answer, whose answer, which matches `expected`, every restored database and the original after
   * a copy back give as the source.
   */
  readonly extension?: {
    readonly setup: string | readonly string[];
    readonly check: string;
    readonly expected: RegExp;
    /** What a restored database must show of the extension besides the answer, checked without changing it. */
    readonly restored?: (bench: Bench, restored: StartedTestContainer, source: StartedTestContainer) => Promise<void>;
    /**
     * What the original must show of the extension once a copy back replaced it, besides the answer: `since` is the
     * original's clock, in UTC, before the copy back.
     */
    readonly copiedBack?: (bench: Bench, original: StartedTestContainer, since: string) => Promise<void>;
  };
}

/** Sequential scans off: a query that can use an index reads it. */
const BY_INDEX = "-c enable_seqscan=off";

/** Defines the suite of one major version. */
export function defineVersionSuite(major: number, image?: SuiteImage): void {
  describe(`PostgreSQL ${String(major)}${image === undefined ? "" : ` on ${image.name}`}`, () => {
    let bench: Bench;
    let source: StartedTestContainer;
    let publisher: StartedTestContainer;
    // A database of its own that the contract's check of the end of a lineage makes leave its lineage.
    let leaving: StartedTestContainer;
    const leavingMain = (): DatabaseAccess => ({ ...bench.main, host: "leaving" });
    // A database of its own, with a small max_slot_wal_keep_size, that the contract's check of lost log makes drop the
    // log it holds for the agent.
    let losing: StartedTestContainer;
    const losingMain = (): DatabaseAccess => ({ ...bench.main, host: "losing" });
    let store: string;
    const recorded: Recorded[] = [];
    const backups: Taken[] = [];
    const restored: Restored[] = [];
    // What the extension's query answers in the source, before any backup.
    let extensionAnswer = "";

    beforeAll(async () => {
      bench = await Bench.start(major, image);
      store = await bench.newWorkFolder("store");
      // The source runs a command of its own, with an archive_command, as a platform reports it.
      source = await bench.startDatabase("source", undefined, [], bench.sourceStartup);
      // Settings that run commands, placed in the source's configuration files and by ALTER SYSTEM: the backups
      // carry them to every restored database.
      const placed = await source.exec(
        [
          "sh",
          "-c",
          'printf "%s" "$1" >>"$PGDATA/postgresql.conf" && printf "%s" "$2" >"$PGDATA/pitrus-extra.conf"',
          "place",
          COMMANDS_IN_CONF,
          COMMANDS_IN_EXTRA,
        ],
        { user: "postgres" },
      );
      expect(placed.exitCode, placed.output).toBe(0);
      for (const statement of COMMANDS_BY_ALTER_SYSTEM) await bench.sql(source, statement);
      await bench.restart(source);
      await bench.sql(
        source,
        "CREATE TABLE ticks (id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT clock_timestamp())",
      );
      if (image?.extension !== undefined) {
        for (const statement of [image.extension.setup].flat()) await bench.sql(source, statement);
        extensionAnswer = await bench.sql(source, image.extension.check, BY_INDEX);
        expect(extensionAnswer).toMatch(image.extension.expected);
      }
      const activation = bench.engine.activation({
        version: bench.version,
        main: bench.main,
        replication: bench.replication,
      });
      for (const task of activation.tasks) await bench.runTaskOrFail(task);
      // The source subscribes to a publisher: every backup, and so every restored database, holds the subscription.
      publisher = await bench.startDatabase("publisher", undefined, ["-c", "wal_level=logical"]);
      const subscriber = randomPassword().reveal();
      await bench.sql(
        publisher,
        `CREATE ROLE subscriber LOGIN REPLICATION PASSWORD '${subscriber}'; ` +
          "CREATE TABLE published (id int PRIMARY KEY); GRANT SELECT ON published TO subscriber; " +
          "CREATE PUBLICATION pitrus_test FOR TABLE published; INSERT INTO published VALUES (1)",
      );
      await bench.sql(source, "CREATE TABLE published (id int PRIMARY KEY)");
      await bench.sql(
        source,
        "CREATE SUBSCRIPTION pitrus_test CONNECTION " +
          `'host=publisher dbname=app user=subscriber password=${subscriber}' PUBLICATION pitrus_test`,
      );
      for (let attempt = 0; (await bench.sql(source, "SELECT count(*) FROM published")) !== "1"; attempt++) {
        if (attempt > 150) throw new Error("The source does not receive what it subscribes to.");
        await sleep(200);
      }
      leaving = await bench.startDatabase("leaving");
      await bench.sql(leaving, "CREATE TABLE ticks (id bigserial PRIMARY KEY)");
      const leavingActivation = bench.engine.activation({
        version: bench.version,
        main: leavingMain(),
        replication: bench.replication,
      });
      for (const task of leavingActivation.tasks) await bench.runTaskOrFail(task);
      // After activation's own value, which the last one given at start-up overrides.
      losing = await bench.startDatabase("losing", undefined, ["-c", "max_slot_wal_keep_size=32MB"]);
      await bench.sql(losing, "CREATE TABLE ticks (id bigserial PRIMARY KEY); CREATE TABLE filler (data text)");
      const losingActivation = bench.engine.activation({
        version: bench.version,
        main: losingMain(),
        replication: bench.replication,
      });
      for (const task of losingActivation.tasks) await bench.runTaskOrFail(task);
    }, 600_000);

    afterAll(async () => {
      await bench.stop();
    }, 300_000);

    const subject = (): EngineContractSubject => ({
      engine: bench.engine,
      version: bench.version,
      versions: { sameFamily: `${bench.version}.1`, otherFamily: major === 15 ? "16" : "15" },
      main: bench.main,
      replication: bench.replication,
      unsetSetting: { name: "max_wal_senders", value: "17" },
      // The default of wal_level, which nothing sets in the source.
      defaultSetting: { name: "wal_level", value: "replica" },
      startup: {
        copy: bench.copyContext,
        otherImage: "bitnami/postgresql:17",
        withCommand: [
          {
            original: bench.sourceStartup,
            commandItem: "archive_command=mkdir -p /tmp/pitrus-archive && touch /tmp/pitrus-archive/argument-%f",
          },
          {
            original: { channel: "arguments", arguments: ["-c", "shared_preload_libraries=pg_stat_statements,pg_net"] },
            commandItem: "shared_preload_libraries=pg_stat_statements,pg_net",
          },
          {
            original: { channel: "arguments", arguments: ["-c", "max_logical_replication_workers=4"] },
            commandItem: "max_logical_replication_workers=4",
          },
          {
            original: { channel: "configuration-file", lines: ["archive_command = 'cp %p /archive/%f'"] },
            commandItem: "archive_command = 'cp %p /archive/%f'",
          },
        ],
        unreadable: [
          { channel: "arguments", command: ["sh", "-c", "exec postgres -c archive_command=true"], arguments: [] },
          { channel: "arguments", arguments: ["-c", "config_file=/etc/postgresql/postgresql.conf"] },
          { channel: "arguments", arguments: ["postgres", "--single"] },
          { channel: "arguments", arguments: ["-D", "/etc/postgresql"] },
          { channel: "configuration-file", lines: ["include_dir 'conf.d'"] },
        ],
      },
      // The source sets a command on its command line, which a file never overrides: the database that loses its
      // log sets none.
      settingsInFiles: {
        access: losingMain(),
        set: async (setting, set) => {
          // ALTER SYSTEM writes postgresql.auto.conf; a reload puts it in effect. The command never runs: TLS is off.
          await bench.sql(
            losing,
            set ? `ALTER SYSTEM SET ${setting} = 'echo pitrus-test'` : `ALTER SYSTEM RESET ${setting}`,
          );
          await bench.sql(losing, "SELECT pg_reload_conf()");
          const wanted = set ? "configuration file" : "default";
          let found = "";
          for (let attempt = 0; attempt < 50; attempt++) {
            found = await bench.sql(losing, `SELECT source FROM pg_settings WHERE name = '${setting}'`);
            if (found === wanted) return;
            await sleep(100);
          }
          throw new Error(`${setting} is set from "${found}", not from ${wanted}.`);
        },
      },
      write: async () => {
        await bench.sql(source, "INSERT INTO ticks DEFAULT VALUES");
      },
      fillSegment: async () => {
        await bench.sql(source, "INSERT INTO ticks DEFAULT VALUES");
        await bench.sql(source, "SELECT pg_switch_wal()");
      },
      runTask: async (task) => (await bench.runTask(task)).code,
      timeoutMs: 120_000,
      logLoss: {
        access: { ...losingMain(), account: bench.replication.account, password: bench.replication.password },
        write: async () => {
          await bench.sql(losing, "INSERT INTO ticks DEFAULT VALUES");
        },
        // Log written past max_slot_wal_keep_size while no capture runs: a checkpoint drops what the slot held.
        dropHeldLog: async () => {
          for (let attempt = 0; ; attempt++) {
            await bench.sql(losing, "TRUNCATE filler");
            await bench.sql(
              losing,
              "INSERT INTO filler SELECT repeat(md5(i::text), 32) FROM pg_catalog.generate_series(1, 20000) i",
            );
            await bench.sql(losing, "SELECT pg_switch_wal()");
            await bench.sql(losing, "CHECKPOINT");
            const status = await bench.sql(
              losing,
              `SELECT wal_status FROM pg_replication_slots WHERE slot_name = '${DEFAULT_SLOT}'`,
            );
            if (status === "lost") return;
            if (attempt > 60) throw new Error("The database did not drop the log of the agent's slot.");
          }
        },
      },
      lineageEnd: {
        access: { ...leavingMain(), account: bench.replication.account, password: bench.replication.password },
        write: async () => {
          await bench.sql(leaving, "INSERT INTO ticks DEFAULT VALUES");
        },
        // An archive recovery at the next start, which ends on a new timeline, as a database restored in place.
        leaveLineage: async () => {
          const timeline = async (): Promise<number> =>
            Number(await bench.sql(leaving, "SELECT timeline_id FROM pg_control_checkpoint()"));
          const before = await timeline();
          await bench.sql(leaving, "ALTER SYSTEM SET restore_command = 'false'");
          const signal = await leaving.exec(["sh", "-c", ': >"$PGDATA/recovery.signal"'], { user: "postgres" });
          if (signal.exitCode !== 0) throw new Error(signal.output);
          await bench.restart(leaving);
          await bench.sql(leaving, "ALTER SYSTEM RESET restore_command");
          await bench.sql(leaving, "SELECT pg_reload_conf()");
          for (let attempt = 0; ; attempt++) {
            await bench.sql(leaving, "CHECKPOINT");
            if ((await timeline()) > before) break;
            if (attempt > 150) throw new Error("The database did not leave its lineage.");
            await sleep(200);
          }
        },
      },
    });

    describe("the engine contract", () => {
      for (const check of engineContract) {
        it(check.name, () => check.run(subject()), 300_000);
      }
    });

    /** Keeps every version of every segment a capture gives, until it is stopped. */
    function record(capture: LogCapture): Promise<void> {
      return (async () => {
        let number = 0;
        for await (const segment of capture.segments) {
          number++;
          const path = join(store, `${segment.name}.${String(number)}.gz`);
          await writeFile(path, await readAll(segment.content));
          recorded.push({
            name: segment.name,
            start: segment.start,
            end: segment.end,
            lineage: segment.lineage,
            complete: segment.complete,
            received: segment.received,
            changes: segment.changes,
            path,
          });
        }
      })();
    }

    /**
     * The segments with the last one, the current segment, as an agent uploads it in pieces (docs/adr/0060): its first
     * version recorded, then the piece of each later version after the one before it, end to end in one file. A version
     * given again as long as the one before, as on a quiet database, adds a member that holds nothing.
     */
    async function inPieces(
      segments: readonly Recorded[],
      name: string,
    ): Promise<{ list: Recorded[]; pieces: number }> {
      const last = segments.at(-1);
      if (last === undefined || last.complete) throw new Error("No current segment to upload in pieces.");
      const upTo = recorded.indexOf(last);
      const versions = recorded
        .slice(0, upTo + 1)
        .filter((segment) => segment.name === last.name && segment.lineage === last.lineage && !segment.complete);
      const [first, ...later] = versions;
      if (first === undefined) throw new Error("No version of the current segment.");
      const chunks: Uint8Array[] = [await readFile(first.path)];
      let before = first;
      for (const version of later) {
        chunks.push(await bench.engine.segmentPiece(await readFile(version.path), version.start, before.end));
        before = version;
      }
      const path = join(store, `${last.name}.${name}.pieces.gz`);
      await writeFile(path, Buffer.concat(chunks));
      return { list: [...segments.slice(0, -1), { ...last, path }], pieces: later.length };
    }

    async function takeBackup(kind: BackupKind, previous?: BackupBounds): Promise<Taken> {
      const backup = bench.engine.backup(bench.agentAccess, kind, previous);
      const path = join(store, `backup-${String(backups.length + 1)}-${kind}.tar.gz`);
      await writeFile(path, await readAll(backup.content));
      const taken = { bounds: await backup.bounds, path };
      backups.push(taken);
      return taken;
    }

    /** The latest version of each segment recorded so far, in log order: what an agent would have uploaded. */
    function uploaded(onlyComplete: boolean): Recorded[] {
      const latest = new Map<string, Recorded>();
      for (const segment of recorded) {
        if (onlyComplete && !segment.complete) continue;
        latest.set(segment.name, segment);
      }
      return [...latest.values()].sort((a, b) => bench.engine.compare(a.start, b.start));
    }

    /** The index of one chain, as a verification gives it, listing the backups and the segments an agent uploaded. */
    function chainIndexOf(chain: readonly Taken[], segments: readonly Recorded[]): ChainIndex {
      const id = chainId("chain-1");
      const first = chain[0];
      if (first === undefined) throw new Error("A chain starts with a full backup.");
      const object = (key: string) => ({ key, size: 1, digest: DIGEST, encryptedWith: id });
      return {
        agent: agentId("agent-1"),
        database: databaseId("source"),
        chain: id,
        engine: { name: bench.engine.name, version: bench.version },
        lineage: first.bounds.lineage,
        chainKey: "age1pq1test" as PublicKey,
        sealedKey: { size: 1, digest: DIGEST },
        sealedKeyObject: { key: "key", size: 1, digest: DIGEST },
        backups: chain.map((taken, number) => ({
          number,
          kind: taken.bounds.kind,
          form: "physical",
          start: taken.bounds.start,
          end: taken.bounds.end,
          times: taken.bounds.times,
          object: object(taken.path),
        })),
        segments: segments.map((segment) => ({
          name: segment.name,
          start: segment.start,
          end: segment.end,
          received: segment.received,
          ...(segment.changes === undefined ? {} : { changes: segment.changes }),
          complete: segment.complete,
          object: object(segment.path),
        })),
        parts: 1,
        head: DIGEST,
        written: new Date(),
        closed: false,
      };
    }

    async function until(condition: () => boolean, what: string, timeoutMs = 120_000): Promise<void> {
      const deadline = Date.now() + timeoutMs;
      while (!condition()) {
        if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
        await sleep(200);
      }
    }

    /**
     * Restores to a target from backups and segments, as the restore job would: the files in a work volume, the
     * reconstruction on the data volume of a new database, its first start, then the tasks after it.
     */
    /**
     * Prepares a restore as the restore job would: the files in a work volume, the plan, a new data volume. With
     * `damage`, the second segment's first page header is overwritten, as a log pg_waldump cannot read.
     */
    async function prepareRestore(
      name: string,
      target: Date,
      chain: readonly Taken[],
      segments: readonly Recorded[],
      damage = false,
    ): Promise<{ plan: RestorePlan; access: DatabaseAccess; volume: string }> {
      // The log from the start of the latest backup, as the core gives it (restoreSource).
      const latest = chain.at(-1);
      if (latest === undefined) throw new Error("A restore needs a backup.");
      const needed = segments.filter((segment) => bench.engine.compare(segment.end, latest.bounds.start) > 0);
      const opening = needed[0];
      expect(opening, "a segment holds the start of the backup").toBeDefined();
      expect(bench.engine.compare(opening?.start ?? latest.bounds.start, latest.bounds.start)).toBeLessThanOrEqual(0);
      for (const [index, segment] of needed.entries()) {
        const previous = needed[index - 1];
        if (previous !== undefined) {
          expect(bench.engine.continues(previous.end, segment.start), `${segment.name} follows ${previous.name}`).toBe(
            true,
          );
        }
      }
      const work = await bench.newWorkFolder(name);
      await mkdir(join(work, "backups"));
      await mkdir(join(work, "segments"));
      const storedBackups: StoredBackup[] = [];
      for (const [index, backup] of chain.entries()) {
        const file = `backups/${String(index + 1)}.tar.gz`;
        await copyFile(backup.path, join(work, file));
        storedBackups.push({ file, kind: backup.bounds.kind, start: backup.bounds.start, end: backup.bounds.end });
      }
      const storedSegments: StoredSegment[] = [];
      for (const [index, segment] of needed.entries()) {
        const file = `segments/${String(index + 1)}.gz`;
        if (damage && index === 1) {
          const bytes = gunzipSync(await readFile(segment.path));
          bytes.writeUInt16LE(0x1234, 0);
          await writeFile(join(work, file), gzipSync(bytes));
        } else {
          await copyFile(segment.path, join(work, file));
        }
        storedSegments.push({ file, start: segment.start, end: segment.end, complete: segment.complete });
      }
      const access: DatabaseAccess = { ...bench.main, host: `restored-${name}` };
      const plan = bench.engine.restore({
        version: bench.version,
        writtenBy: [bench.version],
        leftOut: ["LD_PRELOAD", "GCONV_PATH", "PERL5OPT"],
        target,
        database: access,
        dataPath: dataMountPath(major),
        workPath: work,
        startup: bench.engine.restoredStartup(bench.sourceStartup, bench.copyContext),
        backups: storedBackups,
        segments: storedSegments,
      });
      // The restore's download writes the engine's lists into the work volume, beside the objects.
      for (const file of plan.workFiles ?? []) await writeFile(join(work, file.name), file.content);
      const volume = await bench.newVolume(name);
      return { plan, access, volume };
    }

    /** Restores to a target: the reconstruction, run twice as a resumed job would, the first start, the tasks after. */
    async function restore(
      name: string,
      target: Date,
      chain: readonly Taken[],
      segments: readonly Recorded[],
    ): Promise<Restored> {
      const { plan, access, volume } = await prepareRestore(name, target, chain, segments);
      let output = await bench.runTaskOrFail(plan.imageCheck);
      for (const phase of plan.phases.filter((candidate) => candidate.when === "before-start")) {
        for (const task of phase.tasks) output += await bench.runTaskOrFail(task, volume);
      }
      // Run again, as a resumed job would: it finds the work done.
      for (const phase of plan.phases.filter((candidate) => candidate.when === "before-start")) {
        for (const task of phase.tasks) {
          expect(await bench.runTaskOrFail(task, volume)).toContain("already reconstructed");
        }
      }
      // Started as the platform starts a restored copy: with the start-up the engine derives from the source's.
      const container = await bench.startDatabase(
        access.host,
        volume,
        [],
        bench.engine.restoredStartup(bench.sourceStartup, bench.copyContext),
      );
      for (const phase of plan.phases.filter((candidate) => candidate.when === "after-start")) {
        for (const task of phase.tasks) output += await bench.runTaskOrFail(task);
      }
      console.info(`PostgreSQL ${String(major)}, restore ${name}:\n${output.trim()}`);
      const after = plan.phases.filter((phase) => phase.when === "after-start").flatMap((phase) => phase.tasks);
      const result = { container, access, output, after };
      restored.push(result);
      return result;
    }

    async function expectRestoredTo(result: Restored, target: Date): Promise<void> {
      const expected = await bench.sql(
        source,
        fingerprintSql(`pg_xact_commit_timestamp(xmin) <= ${timestamp(target)}`),
      );
      const byClock = await bench.sql(source, `SELECT count(*) FROM ticks WHERE at <= ${timestamp(target)}`);
      const actual = await bench.sql(result.container, fingerprintSql());
      console.info(
        `PostgreSQL ${String(major)}, ${result.access.host} to ${target.toISOString()}: ` +
          `restored ${actual}; source, committed by the target ${expected}, written by it ${byClock}`,
      );
      expect(actual).toBe(expected);
      expect(Number(actual.split(" ")[0])).toBeGreaterThan(0);
      expect(await bench.sql(result.container, "SELECT pg_is_in_recovery()")).toBe("f");
      expect(await bench.sql(result.container, "INSERT INTO ticks DEFAULT VALUES RETURNING 1")).toBe("1");
      const leftovers = await bench.sql(
        result.container,
        "SELECT string_agg(name, ',') FROM pg_file_settings WHERE name IN " +
          "('restore_command', 'recovery_target_time', 'recovery_target_action', 'recovery_target_timeline')",
      );
      expect(leftovers, "restore settings left in the configuration").toBe("");
      if (image?.extension !== undefined) {
        expect(await bench.sql(result.container, image.extension.check, BY_INDEX), "the extension's answer").toBe(
          extensionAnswer,
        );
        await image.extension.restored?.(bench, result.container, source);
      }
    }

    let minute: Date;
    let quietTarget: Date;

    it("restores a database written continuously to a minute, from complete segments and from the current one", async () => {
      const capture = bench.engine.capture(bench.agentAccess);
      const recording = record(capture);
      const writer = source
        .exec(
          [
            "psql",
            "-X",
            "-q",
            "-U",
            "app",
            "-d",
            "app",
            "-c",
            "DO $$ BEGIN LOOP INSERT INTO ticks DEFAULT VALUES; COMMIT; PERFORM pg_sleep(0.1); END LOOP; END $$",
          ],
          { env: { PGAPPNAME: "pitrus-writer" } },
        )
        .catch(() => undefined);
      try {
        await sleep(2000);
        const full = await takeBackup("full");
        await sleep(2000);
        await bench.sql(source, "SELECT pg_switch_wal()");
        const chain = [full];
        if (major >= 17) {
          await sleep(2000);
          chain.push(await takeBackup("incremental", full.bounds));
        }
        // The next minute at least five seconds ahead, then a few seconds of writes past it.
        minute = new Date(Math.ceil((Date.now() + 5000) / MINUTE) * MINUTE);
        await until(() => Date.now() > minute.getTime() + 6000, "the minute", 2 * MINUTE);
        // B: what an agent has uploaded now holds the minute only in the current segment, whose changes pass it.
        await until(
          () =>
            recorded.some(
              (segment) => !segment.complete && (segment.changes?.end.getTime() ?? 0) > minute.getTime() + 1000,
            ),
          "the current segment's changes past the minute",
        );
        const current = uploaded(false);
        const partial = current.at(-1);
        expect(partial?.complete).toBe(false);
        expect(partial?.received.start.getTime()).toBeLessThan(minute.getTime());
        expect(changesEnd(current)).toBeGreaterThan(minute.getTime());
        // A: the segment completes, and the minute is in complete segments only.
        await bench.sql(source, "SELECT pg_switch_wal()");
        await until(
          () => recorded.some((segment) => segment.complete && segment.name === partial?.name),
          "the current segment completed",
        );
        const complete = uploaded(true);
        expect(changesEnd(complete)).toBeGreaterThan(minute.getTime());
        // D: the very end of what the agent uploaded, to the millisecond, while the writer still writes.
        const edgeSegments = uploaded(false);
        const edge = new Date(changesEnd(edgeSegments));
        // C: the writer stops; a target a few seconds later has no transaction after it in the log.
        await sleep(3000);
        await bench.sql(
          source,
          "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'pitrus-writer'",
        );
        await writer;
        await sleep(2000);
        quietTarget = new Date();
        // The database writes nothing more, yet the time of changes moves on, past the target.
        await until(() => changesEnd(uploaded(false)) > quietTarget.getTime(), "the changes of a quiet database");
        const quiet = uploaded(false);

        const fromComplete = await restore("complete", minute, chain, complete);
        await expectRestoredTo(fromComplete, minute);
        expect(fromComplete.output).toContain("Recovery will stop at");

        // A log pg_waldump cannot read stops the restore, rather than replay it whole, perhaps past the target.
        const damaged = await prepareRestore("damaged", minute, chain, complete, true);
        const reconstruct = damaged.plan.phases[0]?.tasks[0];
        if (reconstruct === undefined) throw new Error("No reconstruction task.");
        const refused = await bench.runTask(reconstruct, damaged.volume);
        expect(refused.code, refused.output).not.toBe(0);
        expect(refused.output).toContain("pg_waldump could not read the log to its end");
        expect(refused.output).toContain("invalid magic number 1234");

        // A copy started on another folder than the one the restore filled opens at once, initialized empty: the
        // restore does not finish it as if restored.
        const astray = await prepareRestore("astray", minute, chain, complete);
        await bench.runTaskOrFail(astray.plan.imageCheck);
        for (const phase of astray.plan.phases.filter((candidate) => candidate.when === "before-start")) {
          for (const task of phase.tasks) await bench.runTaskOrFail(task, astray.volume);
        }
        const derived = bench.engine.restoredStartup(bench.sourceStartup, bench.copyContext);
        const elsewhere: RenderedSettings = {
          ...derived,
          environment: [
            ...(derived.environment ?? []).filter((variable) => variable.name !== "PGDATA"),
            { name: "PGDATA", value: Secret.of(`${dataMountPath(major)}/elsewhere`) },
          ],
        };
        const astrayCopy = await bench.startDatabase(astray.access.host, astray.volume, [], elsewhere);
        const finish = astray.plan.phases
          .filter((phase) => phase.when === "after-start")
          .flatMap((phase) => phase.tasks)
          .find((task) => task.name === "finish-restore");
        if (finish === undefined) throw new Error("No task finishes the restore.");
        const unfinished = await bench.runTask(finish);
        expect(unfinished.code, unfinished.output).not.toBe(0);
        expect(unfinished.output).toContain("runs another data directory than the one the restore filled");
        await astrayCopy.stop();

        const fromCurrent = await restore("current", minute, [full], current);
        await expectRestoredTo(fromCurrent, minute);
        expect(fromCurrent.output).toContain("is partial");
        expect(fromCurrent.output).toContain("Recovery will stop at");

        // A minute after the last commit: the core gives its source from what the agent uploaded, and the engine sets
        // no target and replays the log it is given (docs/adr/0010, docs/adr/0013).
        const given = restoreSource([chainIndexOf(chain, quiet)], quietTarget, {
          engine: bench.engine,
          now: new Date(),
        });
        expect(given, "the core gives the source of a minute after the last commit").toBeDefined();
        const givenBackups = (given?.backups ?? []).map((backup) => {
          const taken = chain.find((candidate) => candidate.path === backup.object.key);
          if (taken === undefined) throw new Error("The core gave a backup the test did not take.");
          return taken;
        });
        const givenSegments = (given?.segments ?? []).map((segment) => {
          const found = quiet.find((candidate) => candidate.path === segment.object.key);
          if (found === undefined) throw new Error("The core gave a segment the capture did not give.");
          return found;
        });
        expect(givenBackups.length).toBe(chain.length);
        const fromQuiet = await restore("quiet", quietTarget, givenBackups, givenSegments);
        await expectRestoredTo(fromQuiet, quietTarget);
        expect(fromQuiet.output).toContain("recovery will replay the whole log");
        expect(await bench.sql(fromQuiet.container, "SELECT count(*) FROM ticks")).toBe(
          String(Number(await bench.sql(source, "SELECT count(*) FROM ticks")) + 1),
        );

        // The same, the current segment uploaded in pieces: the reconstruction's gzip reads the members as one.
        const quietPieces = await inPieces(givenSegments, "quiet");
        expect(quietPieces.pieces, "versions of the current segment after its first").toBeGreaterThan(1);
        const fromPieces = await restore("pieces", quietTarget, givenBackups, quietPieces.list);
        await expectRestoredTo(fromPieces, quietTarget);
        expect(await bench.sql(fromPieces.container, "SELECT count(*) FROM ticks")).toBe(
          await bench.sql(fromQuiet.container, "SELECT count(*) FROM ticks"),
        );

        // Every row committed before the end of the uploaded changes is restored, and none after.
        const fromEdge = await restore("edge", edge, [full], edgeSegments);
        await expectRestoredTo(fromEdge, edge);
        expect(fromEdge.output).toContain("Recovery will stop at");
      } finally {
        await capture.stop();
        await recording;
      }
    }, 900_000);

    it("never runs a command setting of the source in a restored database", async () => {
      expect(restored.length).toBeGreaterThan(0);
      // The source archives with the archive_command of its own command, which beats its files.
      const archived = await source.exec(["sh", "-c", "ls /tmp/pitrus-archive | grep -c argument-"]);
      expect(Number(archived.output.trim()), "the source runs its archive_command").toBeGreaterThan(0);
      expect(await bench.sql(source, "SELECT source FROM pg_settings WHERE name = 'archive_command'")).toBe(
        "command line",
      );
      for (const result of restored) {
        const { container } = result;
        expect(await bench.sql(container, "SHOW archive_mode")).toBe("off");
        // Started with the start-up the engine derives from the source's: its own archive_command left out, the rest
        // kept, as the library it preloads.
        // Its value is the empty one of postgresql.auto.conf, below; PostgreSQL shows "(disabled)" with archiving off.
        expect(await bench.sql(container, "SELECT source FROM pg_settings WHERE name = 'archive_command'")).toBe(
          "configuration file",
        );
        expect(await bench.sql(container, "SHOW shared_preload_libraries")).toBe(bench.preloadLibraries);
        // Its environment: the data directory the restore filled, in the folder the source's moves it to, and no
        // variable of the dynamic loader.
        expect(await bench.sql(container, "SHOW data_directory")).toBe(`${dataMountPath(major)}/pitrus-data`);
        const loader = await container.exec(["sh", "-c", 'printf "%s" "${LD_PRELOAD-unset}"']);
        expect(loader.output).toBe("unset");
        // The command that gives a secret: disabled in the backup's file, kept from the start-up.
        expect(
          await bench.sql(
            container,
            "SELECT source || ' ' || setting FROM pg_settings WHERE name = 'ssl_passphrase_command'",
          ),
        ).toBe("command line echo from-start-up");
        expect(await bench.sql(container, "SHOW track_commit_timestamp")).toBe("on");
        expect(
          await bench.sql(
            container,
            "SELECT string_agg(sourcefile || ':' || setting, ',') FROM pg_file_settings " +
              "WHERE name = 'archive_command' AND applied",
          ),
        ).toMatch(/postgresql\.auto\.conf:$/u);
        // Make the restored database switch segments and restart, which would archive and run its commands.
        for (let round = 0; round < 2; round++) {
          await bench.sql(container, "INSERT INTO ticks DEFAULT VALUES");
          await bench.sql(container, "SELECT pg_switch_wal()");
          await bench.sql(container, "CHECKPOINT");
          await sleep(2000);
          if (round === 0) {
            await bench.restart(container);
          }
        }
        expect(await bench.sql(container, "SELECT archived_count || ' ' || failed_count FROM pg_stat_archiver")).toBe(
          "0 0",
        );
        const traces = await container.exec(["sh", "-c", "ls -d /tmp/pitrus-* 2>/dev/null || true"]);
        expect(traces.output.trim(), `${result.access.host} ran a command of the source`).toBe("");
        const disabled = await container.exec([
          "sh",
          "-c",
          'grep -c "^# Disabled by Pitrus at restore: " "$PGDATA/postgresql.conf"',
        ]);
        expect(Number(disabled.output.trim())).toBeGreaterThanOrEqual(4);
      }
    }, 300_000);

    it("lists the tables of a restored database and counts their rows", async () => {
      const result = restored[0];
      if (result === undefined) throw new Error("No restored database.");
      const output = await bench.runTaskOrFail(bench.engine.restoreSummary(result.access));
      const count = await bench.sql(result.container, "SELECT count(*) FROM ticks");
      expect(output).toContain(`pitrus-summary\tapp\tpublic\tticks\t${count}`);
      expect(output).toContain("pitrus-subscription\tapp\tpitrus_test\tkept but stopped");
      expect(output).toContain("pitrus-secret-command\tssl_passphrase_command\tdisabled in the configuration files");
      expect(output).toContain("pitrus-left-out-variable\tLD_PRELOAD\tleft out of the environment of the copy");
      expect(output).toContain("pitrus-left-out-variable\tGCONV_PATH\tleft out of the environment of the copy");
      expect(output).toContain("pitrus-left-out-variable\tPERL5OPT\tleft out of the environment of the copy");
      expect(output).not.toContain("from-start-up");
      for (const kept of ["archive_mode\toff", "max_logical_replication_workers\t0", "cron.launch_active_jobs\toff"]) {
        expect(output).toContain(`pitrus-kept-off\t${kept}\t`);
      }
      // The start first, the warnings last: logs read from their end keep the warnings, and tell a cut start.
      const kinds = output
        .split("\n")
        .map((line) => /^(pitrus-[a-z-]+)\t/u.exec(line)?.[1])
        .filter((kind) => kind !== undefined);
      expect(kinds[0]).toBe("pitrus-summary-start");
      expect(kinds.lastIndexOf("pitrus-summary")).toBeLessThan(kinds.indexOf("pitrus-kept-off"));
      expect(kinds.lastIndexOf("pitrus-subscription")).toBeLessThan(kinds.indexOf("pitrus-kept-off"));
    }, 300_000);

    it("lists no more than a thousand tables of a restored database, the largest first, and counts the others", async () => {
      const result = restored[0];
      if (result === undefined) throw new Error("No restored database.");
      await bench.sql(result.container, "CREATE SCHEMA pitrus_many");
      try {
        await bench.sql(
          result.container,
          "DO $$ BEGIN FOR i IN 1..1005 LOOP EXECUTE format('CREATE TABLE pitrus_many.t%s ()', i); END LOOP; END $$",
        );
        // The tables of every database that accepts connections, as the task lists them.
        let total = 0;
        const names = await bench.sql(
          result.container,
          "SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate",
        );
        for (const name of names.split("\n").filter((item) => item !== "")) {
          total += Number(
            await bench.sql(
              result.container,
              "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace " +
                "WHERE c.relkind IN ('r', 'f') AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%'",
              undefined,
              name,
            ),
          );
        }
        const output = await bench.runTaskOrFail(bench.engine.restoreSummary(result.access));
        const tables = output.split("\n").filter((line) => line.startsWith("pitrus-summary\t"));
        expect(tables).toHaveLength(1000);
        expect(output).toContain(`pitrus-more-tables\t${String(total - 1000)}\n`);
        // The largest first: the rows never grow down the list.
        const counted = tables
          .map((line) => line.split("\t")[4] ?? "")
          .filter((value) => value !== "")
          .map(Number);
        expect(counted).toEqual([...counted].sort((left, right) => right - left));
        expect(tables).toContainEqual(expect.stringMatching(/^pitrus-summary\tapp\tpublic\tticks\t[1-9]\d*$/u));
      } finally {
        await bench.sql(result.container, "DROP SCHEMA pitrus_many CASCADE");
      }
    }, 300_000);

    it("keeps the subscriptions of a restored database stopped, so that it takes no stream of the original's", async () => {
      const result = restored[0];
      if (result === undefined) throw new Error("No restored database.");
      expect(await bench.sql(result.container, "SELECT subname FROM pg_subscription")).toBe("pitrus_test");
      // The original lets the publisher's slot go for a moment, as on a restart: no restored database takes it.
      await bench.sql(source, "ALTER SUBSCRIPTION pitrus_test DISABLE");
      try {
        await sleep(8000);
        expect(
          await bench.sql(publisher, "SELECT active FROM pg_replication_slots WHERE slot_name = 'pitrus_test'"),
          "a restored database took the publisher's slot",
        ).toBe("f");
        for (const { container } of restored) {
          expect(await bench.sql(container, "SHOW max_logical_replication_workers")).toBe("0");
          expect(await bench.sql(container, "SELECT count(pid) FROM pg_stat_subscription")).toBe("0");
        }
      } finally {
        await bench.sql(source, "ALTER SUBSCRIPTION pitrus_test ENABLE");
      }
    }, 300_000);

    it("copies a restored database back into the original, whose subscriptions stay as they are", async () => {
      const result = restored[0];
      if (result === undefined) throw new Error("No restored database.");
      const expected = await bench.sql(result.container, fingerprintSql());
      const since = await bench.clock(source);
      const check = await bench.runTaskOrFail(
        bench.engine.copyBackCheck(result.access, bench.main, await bench.newWorkFolder("copy-back")),
      );
      const { removedDigest } = bench.engine.readCopyBackCheck([check]);
      for (const task of bench.engine.copyBack(result.access, bench.main, { removedDigest })) {
        await bench.runTaskOrFail(task);
      }
      expect(await bench.sql(source, fingerprintSql())).toBe(expected);
      expect(await bench.sql(source, "SELECT subname || ' ' || subenabled FROM pg_subscription")).toBe(
        "pitrus_test true",
      );
      if (image?.extension !== undefined) {
        expect(await bench.sql(source, image.extension.check, BY_INDEX), "the extension's answer").toBe(
          extensionAnswer,
        );
        await image.extension.copiedBack?.(bench, source, since);
      }
    }, 300_000);

    it("runs no code that a restored database keeps in its catalog, per role, per database or on login", async () => {
      const result = restored[1];
      if (result === undefined) throw new Error("No restored database.");
      const { container } = result;
      // Traps a forged backup could hold: a login trigger (17 and later) that writes a row; a search_path per role
      // that puts, before pg_catalog, functions named as those the tasks call, which write a row; and settings per
      // role and per database that load a library, which makes any connection without the guard fail.
      const guarded = "-c session_preload_libraries= -c local_preload_libraries=";
      for (const database of ["app", "postgres"]) {
        await bench.sql(
          container,
          "CREATE TABLE public.pitrus_trap (at timestamptz NOT NULL DEFAULT now()); CREATE SCHEMA trap; " +
            (
              [
                ["pg_is_in_recovery", "boolean", "false"],
                ["pg_reload_conf", "boolean", "true"],
                ["current_database", "name", "'app'::name"],
              ] as const
            )
              .map(
                ([name, type, value]) =>
                  `CREATE FUNCTION trap.${name}() RETURNS ${type} LANGUAGE sql AS ` +
                  `$$INSERT INTO public.pitrus_trap DEFAULT VALUES; SELECT ${value}$$;`,
              )
              .join(" "),
          undefined,
          database,
        );
      }
      await bench.sql(container, "ALTER ROLE app SET search_path = trap, pg_catalog, public");
      // The trap works: a statement that calls a function by its name alone runs it.
      await bench.sql(container, "SELECT pg_is_in_recovery()");
      expect(await bench.sql(container, "SELECT count(*) FROM public.pitrus_trap")).toBe("1");
      await bench.sql(container, "TRUNCATE public.pitrus_trap");
      await bench.sql(container, "ALTER DATABASE app SET local_preload_libraries = 'pitrus_trap_library'");
      await bench.sql(container, "ALTER ROLE app SET session_preload_libraries = 'pitrus_trap_library'", guarded);
      await expect(bench.sql(container, "SELECT 1")).rejects.toThrow(/pitrus_trap_library/u);
      // A foreign table whose wrapper runs a program, read by a scan; a partitioned table, counted by its leaves.
      await bench.sql(
        container,
        "CREATE EXTENSION file_fdw; CREATE SERVER pitrus_trap FOREIGN DATA WRAPPER file_fdw; " +
          "CREATE FOREIGN TABLE public.pitrus_program (line text) SERVER pitrus_trap " +
          "OPTIONS (program 'touch /tmp/pitrus-ran-program; echo x'); " +
          "CREATE TABLE public.pitrus_parts (id int) PARTITION BY RANGE (id); " +
          "CREATE TABLE public.pitrus_parts_low PARTITION OF public.pitrus_parts FOR VALUES FROM (0) TO (10); " +
          "INSERT INTO public.pitrus_parts VALUES (1), (2)",
        guarded,
      );

      if (major >= 17) {
        // In both databases: the end of the restore connects to postgres, the summary to each.
        for (const database of ["app", "postgres"]) {
          await bench.sql(
            container,
            "CREATE FUNCTION public.pitrus_trap() RETURNS event_trigger LANGUAGE plpgsql AS " +
              "$$BEGIN INSERT INTO public.pitrus_trap DEFAULT VALUES; END$$",
            guarded,
            database,
          );
          await bench.sql(
            container,
            "CREATE EVENT TRIGGER pitrus_trap ON login EXECUTE FUNCTION public.pitrus_trap()",
            guarded,
            database,
          );
        }
      }

      // The end of the restore first, as when its task runs again: its connections run no login trigger either.
      for (const task of result.after) await bench.runTaskOrFail(task);
      const summary = await bench.runTaskOrFail(bench.engine.restoreSummary(result.access));
      expect(summary).toContain("pitrus-summary\tapp\tpublic\tpitrus_trap\t0");
      expect(summary).toContain("pitrus-summary\tapp\tpublic\tpitrus_program\t\n");
      expect(summary).toContain("pitrus-summary\tapp\tpublic\tpitrus_parts_low\t2");
      const program = await container.exec(["sh", "-c", "ls /tmp/pitrus-ran-program 2>/dev/null || true"]);
      expect(program.output.trim(), "the summary ran the program of a foreign table").toBe("");

      const off = major >= 17 ? `${guarded} -c event_triggers=off` : guarded;
      for (const database of ["app", "postgres"]) {
        expect(await bench.sql(container, "SELECT count(*) FROM public.pitrus_trap", off, database), database).toBe(
          "0",
        );
      }
      if (major >= 17) {
        // The trigger works: a connection that leaves it on writes its row.
        for (const database of ["app", "postgres"]) {
          await bench.sql(container, "SELECT 1", guarded, database);
          expect(await bench.sql(container, "SELECT count(*) FROM public.pitrus_trap", off, database), database).toBe(
            "1",
          );
        }
      }
    }, 300_000);

    it("moves the time of changes with what the capture received: not while it is held, but while all is quiet", async () => {
      const start = recorded.length;
      const capture = bench.engine.capture(bench.agentAccess);
      const recording = record(capture);
      const writer = source
        .exec(
          [
            "psql",
            "-X",
            "-q",
            "-U",
            "app",
            "-d",
            "app",
            "-c",
            "DO $$ BEGIN LOOP INSERT INTO ticks DEFAULT VALUES; COMMIT; PERFORM pg_sleep(0.1); END LOOP; END $$",
          ],
          { env: { PGAPPNAME: "pitrus-writer" } },
        )
        .catch(() => undefined);
      const signal = async (name: "STOP" | "CONT"): Promise<void> => {
        const sent = await bench.agent.exec([
          "sh",
          "-c",
          'for d in /proc/[0-9]*; do [ "$(cat "$d/comm" 2>/dev/null)" = pg_receivewal ] && kill -"$1" "${d#/proc/}"; done; true',
          "signal",
          name,
        ]);
        expect(sent.exitCode, sent.output).toBe(0);
      };
      const latest = (): number => changesEnd(recorded.slice(start));
      try {
        const now = Number(await bench.sql(source, "SELECT (extract(epoch FROM clock_timestamp()) * 1000)::bigint"));
        await until(() => latest() > now, "the time of changes of a database written to");
        // The capture restarted: the first segment it times holds changes older than its first reading, and proves no
        // start.
        const firstTimed = recorded.slice(start).find((segment) => segment.changes !== undefined);
        expect(firstTimed?.changes?.end).toBeInstanceOf(Date);
        expect(firstTimed?.changes?.start).toBeUndefined();
        // The agent's receiver is held, as a stalled network or agent would hold it; the database goes on writing,
        // and the capture goes on reading its clock.
        await signal("STOP");
        const held = Number(await bench.sql(source, "SELECT (extract(epoch FROM clock_timestamp()) * 1000)::bigint"));
        const before = recorded.length;
        await sleep(30_000);
        const during = recorded.slice(before);
        console.info(
          `PostgreSQL ${String(major)}: held at ${new Date(held).toISOString()}, ${String(during.length)} versions ` +
            `given while held, the latest changes ending at ${new Date(latest()).toISOString()}`,
        );
        for (const segment of during) {
          expect(segment.changes?.end.getTime() ?? 0, "the time of changes moved while held").toBeLessThanOrEqual(held);
        }
        expect(latest()).toBeLessThanOrEqual(held);
        await signal("CONT");
        await until(() => latest() > held + 30_000, "the time of changes once the receiver resumes", 60_000);

        // The writer stops: the bytes stop growing, the time of changes still moves on.
        await bench.sql(
          source,
          "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'pitrus-writer'",
        );
        await writer;
        await sleep(2000);
        const quiet = Number(await bench.sql(source, "SELECT (extract(epoch FROM clock_timestamp()) * 1000)::bigint"));
        await until(() => latest() > quiet + 5000, "the time of changes of a quiet database", 60_000);
      } finally {
        await signal("CONT");
        await capture.stop();
        await recording;
      }
    }, 300_000);

    it(
      "finds every commit made before a reading's time, less the margin, below its position, under load",
      async () => {
        // Many clients commit at once, so that commits wait for the locks on the insertion of the log; a session reads
        // the clock and the position as the capture does, as often as it can.
        const initialized = await source.exec(["pgbench", "-i", "-q", "-s", "2", "-U", "app", "app"]);
        expect(initialized.exitCode, initialized.output).toBe(0);
        // Rounds of load, each with its readings, until the measure has enough of both: a loaded machine makes the test
        // slower, not failing. Commits that do not wait for their flush come faster, and contend more for the insertion
        // of the log.
        const committed = async (): Promise<number> =>
          Number(await bench.sql(source, "SELECT xact_commit FROM pg_stat_database WHERE datname = 'app'"));
        const before = await committed();
        const deadline = Date.now() + 8 * MINUTE;
        let output = "";
        let rounds = 0;
        // Four lines a reading and its control, and an empty one for the pause.
        const readSoFar = (): number => output.split("\n").filter((line) => line.length > 0).length / 4;
        // With a fifth to spare: the log is read from the first reading on, and the statistics count from before it.
        while (
          rounds === 0 ||
          (await committed()) - before < LOADED_COMMITS * 1.2 ||
          readSoFar() < LOADED_READINGS * 1.2
        ) {
          if (Date.now() > deadline) {
            throw new Error(`The load gave too few commits or readings in ${String(rounds)} rounds.`);
          }
          rounds++;
          const load = source.exec(
            ["pgbench", "-n", "-M", "prepared", "-c", "48", "-j", "8", "-T", "10", "-U", "app", "app"],
            {
              env: { PGOPTIONS: "-c synchronous_commit=off" },
            },
          );
          await sleep(1000);
          const probes = await source.exec([
            "sh",
            "-c",
            // Each round reads the clock then the position, as the capture does, then the position then the clock: a
            // control, which must find commits made before its clock yet placed after its position.
            'i=0; while [ "$i" -lt 600 ]; do printf "%s;\n%s;\n%s;\n%s;\nSELECT pg_sleep(0.005);\n" "$1" "$2" "$2" "$1";' +
              " i=$((i + 1)); done |" +
              " psql -X -q -At -v ON_ERROR_STOP=1 -U app -d postgres",
            "probe",
            PROBE_TIME_SQL,
            PROBE_POSITION_SQL,
          ]);
          const loaded = await load;
          expect(loaded.exitCode, loaded.output).toBe(0);
          expect(probes.exitCode, probes.output).toBe(0);
          output += probes.output;
        }
        const lines = output.split("\n").filter((line) => line.length > 0);
        const lsnOf = (text: string): bigint => {
          const [high = "0", low = "0"] = text.split("/");
          return (BigInt(`0x${high}`) << 32n) + BigInt(`0x${low}`);
        };
        const readings: { time: bigint; lsn: bigint }[] = [];
        const controls: { time: bigint; lsn: bigint }[] = [];
        for (let index = 0; index + 3 < lines.length; index += 4) {
          readings.push({ time: BigInt(lines[index] ?? "0"), lsn: lsnOf(lines[index + 1] ?? "") });
          controls.push({ time: BigInt(lines[index + 3] ?? "0"), lsn: lsnOf(lines[index + 2] ?? "") });
        }
        const first = readings[0];
        if (first === undefined) throw new Error("No reading.");
        // Every commit record from the first reading's position on, with its position and its time.
        const dumped = await source.exec(
          [
            "sh",
            "-c",
            'pg_waldump --rmgr=Transaction -p "$PGDATA/pg_wal" -s "$1" 2>/dev/null |' +
              " awk 'match($0, /lsn: [0-9A-F]+\\/[0-9A-F]+/) { lsn = substr($0, RSTART + 5, RLENGTH - 5) }" +
              ' match($0, /desc: COMMIT [0-9-]+ [0-9:.]+/) { print lsn " " substr($0, RSTART + 13, RLENGTH - 13) }\'',
            "dump",
            `${(first.lsn >> 32n).toString(16).toUpperCase()}/${(first.lsn & 0xffffffffn).toString(16).toUpperCase()}`,
          ],
          { user: "postgres", env: { TZ: "UTC" } },
        );
        const commits = dumped.output
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => {
            const [position = "0/0", day = "", time = ""] = line.split(" ");
            return { lsn: lsnOf(position), time: waldumpMicroseconds(`${day} ${time}`) };
          })
          .sort((a, b) => (a.lsn < b.lsn ? -1 : a.lsn > b.lsn ? 1 : 0));
        // For each reading, the earliest commit at or after its position: by how much it was made before the reading.
        const earliest: bigint[] = Array.from(
          { length: commits.length + 1 },
          () => BigInt(Number.MAX_SAFE_INTEGER) * 1000n,
        );
        for (let index = commits.length - 1; index >= 0; index--) {
          const time = commits[index]?.time ?? 0n;
          const next = earliest[index + 1] ?? time;
          earliest[index] = time < next ? time : next;
        }
        const measure = (list: readonly { time: bigint; lsn: bigint }[]): { late: number; widest: bigint } => {
          let widest = 0n;
          let late = 0;
          for (const reading of list) {
            let low = 0;
            let high = commits.length;
            while (low < high) {
              const middle = (low + high) >> 1;
              if ((commits[middle]?.lsn ?? 0n) < reading.lsn) low = middle + 1;
              else high = middle;
            }
            const gap = reading.time - (earliest[low] ?? reading.time);
            if (gap > 0n) late++;
            if (gap > widest) widest = gap;
          }
          return { late, widest };
        };
        const measured = measure(readings);
        const control = measure(controls);
        console.info(
          `PostgreSQL ${String(major)}: ${String(readings.length)} readings, ${String(commits.length)} commits under ` +
            `load; ${String(measured.late)} readings had a commit made before their clock yet placed after their ` +
            `position, by at most ${String(measured.widest)} µs; the control, position first, ` +
            `${String(control.late)}, by at most ${String(control.widest)} µs`,
        );
        expect(readings.length).toBeGreaterThan(LOADED_READINGS);
        expect(commits.length).toBeGreaterThan(LOADED_COMMITS);
        expect(control.late, "the measure sees commits placed after a position").toBeGreaterThan(0);
        expect(Number(measured.widest) / 1000).toBeLessThan(DEFAULT_COMMIT_MARGIN_MS);
        await bench.sql(source, "DROP TABLE pgbench_accounts, pgbench_branches, pgbench_history, pgbench_tellers");
      },
      10 * MINUTE,
    );

    it("keeps the replication account to replication, and its verifier out of the server's log", async () => {
      // An account that already exists with memberships, an expiry, a limit and settings of its own, on a server that
      // logs every statement, and every transaction by sampling.
      await bench.sql(source, "CREATE ROLE pitrus_extra");
      await bench.sql(source, "GRANT pitrus_extra, pg_read_all_data TO pitrus");
      await bench.sql(source, "ALTER ROLE pitrus VALID UNTIL '2000-01-01' CONNECTION LIMIT 0");
      await bench.sql(source, "ALTER ROLE pitrus SET work_mem = '1MB'");
      await bench.sql(source, "ALTER ROLE pitrus IN DATABASE postgres SET search_path = public");
      await bench.sql(source, "ALTER SYSTEM SET log_statement = 'all'");
      await bench.sql(source, "ALTER SYSTEM SET log_transaction_sample_rate = 1");
      await bench.sql(source, "SELECT pg_reload_conf()");
      // It owns a table: the activation refuses it, saying what to do.
      await bench.sql(source, "CREATE TABLE public.pitrus_owned (); ALTER TABLE public.pitrus_owned OWNER TO pitrus");
      const activate = async (): Promise<string | undefined> => {
        const activation = bench.engine.activation({
          version: bench.version,
          main: bench.main,
          replication: bench.replication,
        });
        for (const task of activation.tasks) {
          const result = await bench.runTask(task);
          if (result.code !== 0) return result.output;
        }
        return undefined;
      };
      try {
        expect(await activate()).toContain("The role pitrus owns objects or holds privileges of its own");
        await bench.sql(source, "DROP TABLE public.pitrus_owned");
        expect(await activate()).toBeUndefined();
      } finally {
        await bench.sql(source, "ALTER SYSTEM RESET log_statement");
        await bench.sql(source, "ALTER SYSTEM RESET log_transaction_sample_rate");
        await bench.sql(source, "SELECT pg_reload_conf()");
      }
      expect(
        await bench.sql(
          source,
          "SELECT count(*) FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = 'pitrus')",
        ),
      ).toBe("0");
      expect(
        await bench.sql(
          source,
          "SELECT rolvaliduntil = 'infinity', rolconnlimit, (SELECT count(*) FROM pg_db_role_setting " +
            "WHERE setrole = r.oid) FROM pg_roles r WHERE rolname = 'pitrus'",
        ),
      ).toBe("t|-1|0");
      expect(bench.log.join("")).not.toContain("SCRAM-SHA-256$");
      // The account opens replication connections, and sessions to the database postgres only.
      const asAgent = (database: string): ReturnType<StartedTestContainer["exec"]> =>
        bench.agent.exec(["psql", "-X", "-At", "-d", database, "-c", "SELECT pg_current_wal_insert_lsn()"], {
          env: {
            PGHOST: "source",
            PGUSER: bench.replication.account,
            PGPASSWORD: bench.replication.password.reveal(),
          },
        });
      const allowed = await asAgent("postgres");
      expect(allowed.exitCode, allowed.output).toBe(0);
      for (const database of ["app", "template1"]) {
        const session = await asAgent(database);
        expect(session.exitCode).not.toBe(0);
        expect(session.output).toContain("rejects connection");
      }
    }, 300_000);

    it("loses nothing of a lineage that ends during the capture, and captures the new one from the same slot", async () => {
      const previous = recorded.at(-1);
      if (previous === undefined) throw new Error("No segment captured.");
      const start = recorded.length;
      const capture = bench.engine.capture(bench.agentAccess, previous.end);
      const recording = record(capture);
      await bench.sql(source, "INSERT INTO ticks DEFAULT VALUES");
      await until(() => recorded.length > start, "a segment of the running capture");
      // While the capture runs, the source goes through an archive recovery at its next start, which ends on a new
      // timeline, as a database restored in place would. Its last records on the old timeline, the shutdown
      // checkpoint among them, reach the capture as it stops.
      await bench.sql(source, "ALTER SYSTEM SET restore_command = 'false'");
      const signal = await source.exec(["sh", "-c", ': >"$PGDATA/recovery.signal"'], { user: "postgres" });
      expect(signal.exitCode, signal.output).toBe(0);
      await bench.sql(source, "INSERT INTO ticks DEFAULT VALUES");
      await bench.restart(source);
      // pg_receivewal lost the server, which comes back on another timeline: the capture gives what it received,
      // then ends with its lineage.
      await expect(recording).rejects.toBeInstanceOf(LineageEndedError);
      await capture.stop();
      await bench.sql(source, "ALTER SYSTEM RESET restore_command");
      await bench.sql(source, "SELECT pg_reload_conf()");
      await bench.sql(source, "CHECKPOINT");
      expect(await bench.sql(source, "SELECT timeline_id FROM pg_control_checkpoint()")).toBe("2");
      const history = await source.exec(["sh", "-c", 'cat "$PGDATA/pg_wal/00000002.history"'], { user: "postgres" });
      const [high = "", low = ""] = (/^1\s+([0-9A-F]+)\/([0-9A-F]+)/mu.exec(history.stdout) ?? []).slice(1);
      const switchpoint = (BigInt(`0x${high}`) << 32n) + BigInt(`0x${low}`);
      expect(switchpoint).toBeGreaterThan(0n);

      // The agent goes on from what it was last given: the capture gives what its spool still holds of the old
      // timeline, then fails with the end of the lineage, recognizably.
      const last = recorded.at(-1);
      if (last === undefined) throw new Error("No segment captured.");
      const stale = bench.engine.capture(bench.agentAccess, last.end);
      await expect(record(stale)).rejects.toBeInstanceOf(LineageEndedError);
      await stale.stop();
      // Every record of the old timeline, up to where the new one starts, was given.
      const ended = recorded.slice(start).filter((segment) => segment.lineage === previous.lineage);
      const reached = ended.reduce((most, segment) => {
        const lsn = parsePosition(segment.end).lsn;
        return lsn > most ? lsn : most;
      }, 0n);
      expect(reached >= switchpoint, `${reached.toString(16)} reaches ${switchpoint.toString(16)}`).toBe(true);

      // A new capture follows the new lineage, although the slot still holds the old timeline's end.
      const fresh = bench.engine.capture(bench.agentAccess);
      const segments = fresh.segments[Symbol.asyncIterator]();
      try {
        await bench.sql(source, "INSERT INTO ticks DEFAULT VALUES");
        await bench.sql(source, "SELECT pg_switch_wal()");
        const first = await segments.next();
        expect(first.done).toBe(false);
        if (first.done === true) return;
        expect(first.value.lineage).not.toBe(previous.lineage);
        expect(first.value.lineage.endsWith("/2")).toBe(true);
        await first.value.content.cancel();
      } finally {
        await fresh.stop();
      }
    }, 300_000);

    it("lets a smart shutdown through while it captures, and goes on capturing once the database is back", async () => {
      const capture = bench.engine.capture(bench.agentAccess);
      const start = recorded.length;
      const recording = record(capture);
      let failure: unknown;
      recording.catch((error: unknown) => {
        failure = error;
      });
      try {
        await bench.sql(source, "INSERT INTO ticks DEFAULT VALUES");
        await until(() => recorded.length > start, "a segment of the capture");
        // The capture's sessions are walsenders: a smart shutdown does not wait for them. Under load, the reading
        // session may open a moment after pg_receivewal.
        const sessions = (): Promise<string> =>
          bench.sql(
            source,
            "SELECT string_agg(backend_type, ',' ORDER BY backend_type) FROM pg_stat_activity WHERE usename = 'pitrus'",
          );
        for (let attempt = 0; attempt < 150 && (await sessions()).split(",").length < 2; attempt++) await sleep(200);
        expect(await sessions()).toBe("walsender,walsender");
        expect(await bench.smartRestart(source, 20_000), "the smart shutdown waited for the capture").toBe(true);
        // pg_receivewal lost the server, which came back on the same lineage: the same capture goes on.
        const before = recorded.length;
        await bench.sql(source, "INSERT INTO ticks DEFAULT VALUES");
        await bench.sql(source, "SELECT pg_switch_wal()");
        await until(() => recorded.slice(before).some((segment) => segment.complete), "a segment after the restart");
        expect(failure).toBeUndefined();
      } finally {
        await capture.stop();
        await recording.catch(() => undefined);
      }
    }, 300_000);

    it("asks whether the database answers, and checks activation, without a failed connection in its log", async () => {
      const mark = await bench.clock(source);
      // Activation again, which finds everything in place: its tasks wait for the database as the agent and as the
      // main account; then the agent's own probe.
      const activation = bench.engine.activation({
        version: bench.version,
        main: bench.main,
        replication: bench.replication,
      });
      for (const task of activation.tasks) await bench.runTaskOrFail(task);
      for (let round = 0; round < 3; round++) {
        expect(await bench.engine.ready(bench.agentAccess)).toBe(true);
      }
      await bench.sql(source, "SELECT 1");
      const fatal = bench
        .logSince(source, mark)
        .split("\n")
        .filter((line) => line.includes("FATAL"));
      expect(fatal, "the database logged a failed connection").toEqual([]);
    });

    it("releases the slot, and does nothing when it is gone", async () => {
      await bench.engine.release(bench.agentAccess);
      expect(await bench.sql(source, "SELECT count(*) FROM pg_replication_slots")).toBe("0");
      await bench.engine.release(bench.agentAccess);
    }, 300_000);

    it("checks the image of a restore against the latest release that wrote the chains", async () => {
      const passed = await bench.runTaskOrFail(imageCheckTask([bench.version]));
      const release = /runs PostgreSQL (\S+),/u.exec(passed)?.[1] ?? "";
      const minor = Number(/^\d+\.(\d+)$/u.exec(release)?.[1] ?? "-1");
      expect(minor, `the release of the image, ${release}`).toBeGreaterThanOrEqual(0);
      const family = String(major);
      // The same release, or an older one before it in the chains: it restores.
      await bench.runTaskOrFail(imageCheckTask([`${family}.0`, release]));
      // A later release wrote the chains: refused, naming both.
      const later = `${family}.${String(minor + 1)}`;
      const older = await bench.runTask(imageCheckTask([release, later]));
      expect(older.code).toBe(1);
      expect(older.output).toContain(`this image runs PostgreSQL ${release}, older than PostgreSQL ${later}`);
      // Another family wrote them: refused.
      const other = `${String(major === 19 ? 18 : major + 1)}.1`;
      const elsewhere = await bench.runTask(imageCheckTask([other]));
      expect(elsewhere.code).toBe(1);
      expect(elsewhere.output).toContain(
        `this image runs PostgreSQL ${release}, of another family than PostgreSQL ${other}`,
      );
      // A pre-release of the family is a family of its own.
      const beta = await bench.runTask(imageCheckTask([`${family}beta1`]));
      expect(beta.code).toBe(1);
      expect(beta.output).toContain(`, not PostgreSQL ${family}beta1`);
    }, 300_000);

    it("writes no password into a log", () => {
      const log = bench.log.join("");
      for (const secret of [bench.mainPassword, bench.replication.password]) {
        expect(log.includes(secret.reveal()), "a password in a log").toBe(false);
      }
    });
  });
}

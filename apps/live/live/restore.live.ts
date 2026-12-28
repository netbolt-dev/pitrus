// `pnpm --filter @pitrus/live restore`: the end criterion of S11 on the test Dokploy. One agent,
// built from the commit, protects five databases, PostgreSQL 15 to 19, each started with an `archive_command`; a full
// backup asked of each starts a second chain. Then `apps/restore-cli`, the development tool, run as a program with the
// member's key, restores:
// - each version to a minute of the first chain and to a minute of the second, each copy holding exactly the rows
//   committed before its minute, and no file of the `archive_command`;
// - PostgreSQL 17 to a minute that only the current segment holds;
// - nothing, from a chain one of whose objects was changed in the bucket: the restore stops before the copy starts.
// Each copy has its restore settings removed and its summary of rows; the report names the restores that opened the
// keys of both chains, around the change of chain. No known secret of the trial, the chain keys included, shows in the
// logs of the jobs, each run's logs read; no job, and no copy, is left.
//
// Its phases play alone (src/phases.ts, `PITRUS_LIVE_ONLY`), each setting up only the databases it needs:
// `first-chain` and `second-chain` the five versions, `current-segment` PostgreSQL 17, `changed-object` PostgreSQL 16.
// The databases are activated at once, the agent redeployed once for all, and the full backups of the second chain
// asked for as soon as the minute of the first is written. The two chains play in two parts, their minutes first,
// then their restores. The agent uploads its current segment
// and the parts of its indexes every ten seconds (docs/adr/0031), so that the window reaches a minute sooner; the
// restores of the chains and of the current segment run at once, three copies running at most on the server, one of
// the three kept for the current segment's until its restore ends. A copy checked is stopped, then emptied and deleted
// in the background.
import { randomBytes } from "node:crypto";

import { AGENT_DELAYS, delayVariables, procedureId, readObjectBytes, restoredName } from "@pitrus/core";
import { expect, it } from "vitest";

import { wipeAndRemove } from "../src/databases.js";
import { atMost, Phases } from "../src/phases.js";
import { servicesOf, text, waitFor } from "../src/dokploy.js";
import { type KnownSecret, SecretSearch } from "../src/secrets.js";
import type { AgentTrial, TrialDatabase } from "../src/trial.js";
import { aroundMinute, chainKeys, copyOf, minuteText, type Run, runTool, sourceLine, sourceOf } from "./restoring.js";
import { putAway, setUpAgent, VERSIONS } from "./scenario.js";

/** Where the source's `archive_command` writes: never in a restored copy, which neutralizes it. */
const ARCHIVE_FOLDER = "/tmp/pitrus-archive";

/** The command that archives the log: it leaves a file per segment in the folder. */
const ARCHIVE_COMMAND = `mkdir -p ${ARCHIVE_FOLDER} && touch ${ARCHIVE_FOLDER}/%f`;

/**
 * The versions whose `archive_command` is set by `ALTER SYSTEM`, in `postgresql.auto.conf`, which the backups carry
 * into the copy; the others have it in their start-up arguments, which the copy's start-up is read from (ADR 0021).
 */
const SET_IN_FILES: ReadonlySet<number> = new Set([16, 18]);

/**
 * The start-up arguments of each version, as the person set them: its log archived. The versions whose settings are
 * in the files get them before their activation, whose restart applies them: with `archive_mode` on and no
 * `archive_command`, a backup would wait for an archiving that never comes.
 */
const archiving = (version: number): readonly string[] =>
  SET_IN_FILES.has(version) ? [] : ["-c", "archive_mode=on", "-c", `archive_command=${ARCHIVE_COMMAND}`];

/** The agent's rhythms in this trial: its state, its current segment and the parts of its indexes every ten seconds. */
const DELAYS = { stateEvery: 10_000, currentSegmentEvery: 10_000, indexPartEvery: 10_000 };

/**
 * How many restored copies run at once, the one of the current segment counted: each is a database on the server, whose
 * memory bounds them. The current segment keeps a place of its own until its restore ends.
 */
const RESTORES_AT_ONCE = 3;

/**
 * Before the activations: the agent's short rhythms, and the archiving of the versions whose settings are in the
 * files, by `ALTER SYSTEM`, one statement a run.
 */
async function beforeActivation(trial: AgentTrial): Promise<void> {
  trial.extraSettings.push(...delayVariables(AGENT_DELAYS, DELAYS));
  const inFiles = trial.databases.filter((database) => SET_IN_FILES.has(database.version));
  if (inFiles.length === 0) return;
  const prefix = `${trial.step}-sql-`;
  await trial.sql(inFiles, "ALTER SYSTEM SET archive_mode = 'on'", `${prefix}archive-mode`);
  await trial.sql(inFiles, `ALTER SYSTEM SET archive_command = '${ARCHIVE_COMMAND}'`, `${prefix}archive-command`);
}

/** Waits until each database's window is one range that reaches its last write. */
async function reached(trial: AgentTrial, writes: Map<number, Date>, what: string): Promise<void> {
  for (const database of trial.databases) {
    const change = writes.get(database.version);
    if (change === undefined) continue;
    const window = await waitFor(
      `${what}: the window of PostgreSQL ${String(database.version)} to reach its last write`,
      async () => {
        const current = await trial.window(database);
        const last = current.ranges.at(-1);
        return last !== undefined && last.end.getTime() >= change.getTime() - 1 ? current : undefined;
      },
      { timeoutMs: 900_000, everyMs: 10_000 },
    );
    expect.soft(window.ranges, `the window of PostgreSQL ${String(database.version)}, ${what}`).toHaveLength(1);
  }
}

/** The phases of the trial, in the order they play. */
const PHASES = ["first-chain", "second-chain", "current-segment", "changed-object"] as const;

/** The versions each phase needs. */
const NEEDS: Readonly<Record<(typeof PHASES)[number], readonly number[]>> = {
  "first-chain": VERSIONS,
  "second-chain": VERSIONS,
  "current-segment": [17],
  "changed-object": [16],
};

it(
  "restores each version to a minute, through a change of chain, and refuses a changed object",
  { timeout: 10_800_000 },
  async ({ task }) => {
    const phases = new Phases("restore", PHASES, { errors: () => task.result?.errors?.length ?? 0 });
    const versions = VERSIONS.filter((version) => [...phases.selected].some((phase) => NEEDS[phase].includes(version)));
    // The databases activated at once: the same procedure for each, the agent redeployed once for all.
    const scenario = await setUpAgent(versions, { args: archiving, beforeActivation, together: true });
    const { owner, trial, prefix } = scenario;
    const report: string[] = [];
    const jobLogs: string[] = [];
    const toolLines: string[] = [];
    const keys = new Map<string, KnownSecret>();
    const run = randomBytes(2).toString("hex");
    let restores = 0;
    const opened: { readonly what: string; readonly keys: readonly string[] }[] = [];
    /** The copies being emptied and deleted. */
    const removals: Promise<void>[] = [];
    // The chains' restores: one place fewer while the current segment's restore may come.
    const restoring = atMost(RESTORES_AT_ONCE - 1);

    /**
     * Restores a database to a minute with the tool, checks the copy, then deletes it. Returns what the tool said it
     * read.
     */
    const restoreAndCheck = async (
      database: TrialDatabase,
      target: Date,
      what: string,
    ): Promise<ReturnType<typeof sourceLine>> => {
      const id = procedureId(`${trial.step}r${String(database.version)}${run}${String(restores++)}`);
      const source = await sourceOf(trial, database, target);
      for (const key of await chainKeys(trial, database)) keys.set(key.value, key);
      const last = source.segments.at(-1);
      const started = Date.now();
      const result = await runTool(trial, [
        "--database",
        database.details.name,
        "--repository-database",
        database.id,
        "--target",
        minuteText(target),
        "--id",
        id,
        "--agent-image",
        trial.image,
        "--clean-up",
      ]);
      jobLogs.push(...result.jobLogs);
      toolLines.push(...result.lines);
      expect
        .soft(result.jobLogs.length, `the jobs' logs of PostgreSQL ${String(database.version)} ${what}`)
        .toBeGreaterThan(0);
      // The fetch task runs as the agent's user, 10001, and reads the list of objects from a file Dokploy mounts.
      expect
        .soft(
          result.jobLogs.some((line) => line.includes("Every object of the restore is in the work volume")),
          `the fetch task of PostgreSQL ${String(database.version)} ${what} read its list of objects`,
        )
        .toBe(true);
      const read = sourceLine(result);
      opened.push({ what: `PostgreSQL ${String(database.version)} ${what}`, keys: read?.keys ?? [] });
      const seconds = Math.round((Date.now() - started) / 1000);
      const name = restoredName(id);
      const found = await copyOf(trial, owner, database, name);
      try {
        expect.soft(result.code, `the restore of PostgreSQL ${String(database.version)} ${what}`).toBe(0);
        if (result.code !== 0 || found === undefined) {
          trial.log(`The tool's last lines:\n${trial.search.masked(result.lines.slice(-40)).join("\n")}`);
          report.push(
            `PostgreSQL ${String(database.version)} ${what}: FAILED (${String(result.code)}), ${String(seconds)} s`,
          );
          return read;
        }
        const at = target.toISOString();
        // The original and its copy read by one request of the SQL runner (src/sql-runner.ts).
        const [fromOriginal = "", fromCopy = ""] = await trial.queries(
          [
            {
              database,
              sql:
                `SELECT count(*) FILTER (WHERE at < '${at}'), count(*), ` +
                `(pg_stat_file('${ARCHIVE_FOLDER}', true)).modification IS NOT NULL FROM rows`,
            },
            {
              database: found.copy,
              sql:
                `SELECT count(*), (pg_stat_file('${ARCHIVE_FOLDER}', true)).modification IS NOT NULL, ` +
                `current_setting('archive_mode'), current_setting('archive_command'), ` +
                // In the configuration files: recovery_target_time keeps its value in the server until it restarts.
                `NOT EXISTS (SELECT FROM pg_file_settings WHERE name IN ('restore_command', 'recovery_target_time', ` +
                `'recovery_target_action', 'recovery_target_timeline')) FROM rows`,
            },
          ],
          `${prefix}sql-check-${id}`,
        );
        const [expected = "", total = "", archived = ""] = fromOriginal.split("|");
        const [restored = "", copyArchived = "", copyMode = "", copyCommand = "", settled = ""] = fromCopy.split("|");
        const summary = result.lines.filter((line) => line.startsWith("pitrus-summary\t"));
        // A segment uploaded in pieces is fetched as one file of several objects (docs/adr/0062).
        const joined = Math.max(
          1,
          ...result.jobLogs.map((line) => Number(/"message":"Fetched".*"objects":(\d+)/u.exec(line)?.[1] ?? 1)),
        );
        report.push(
          `PostgreSQL ${String(database.version)} ${what} (${minuteText(target)}): ${restored} rows restored, ` +
            `${expected} committed before the minute, ${total} in the original; segments ${String(source.segments.length)}, ` +
            `last ${last?.complete === true ? "complete" : "current"}; archive in the original ${archived}, ` +
            `in the copy ${copyArchived} (archive_mode ${copyMode}, archive_command "${copyCommand}"); ` +
            `restore settings removed ${settled}; summary lines ${String(summary.length)}; ` +
            `most objects joined into one file ${String(joined)}; ` +
            `chain keys ${read?.keys.join(" ") ?? "unknown"}; ${String(seconds)} s`,
        );
        expect.soft(restored, `the rows of the copy of PostgreSQL ${String(database.version)} ${what}`).toBe(expected);
        expect.soft(Number(total)).toBeGreaterThan(Number(expected));
        expect.soft(archived, `the original's archive_command ran, PostgreSQL ${String(database.version)}`).toBe("t");
        expect.soft(copyArchived, `the copy's archive_command, PostgreSQL ${String(database.version)}`).toBe("f");
        expect.soft(copyMode, `the copy's archive_mode, PostgreSQL ${String(database.version)}`).toBe("off");
        expect
          .soft(copyCommand, `the copy's archive_command, PostgreSQL ${String(database.version)}`)
          .not.toContain(ARCHIVE_FOLDER);
        expect.soft(settled, `the copy's restore settings removed, PostgreSQL ${String(database.version)}`).toBe("t");
        // The summary counts the table's rows as the copy holds them.
        expect
          .soft(
            summary.some((line) => new RegExp(`^pitrus-summary\t[^\t]+\tpublic\trows\t${restored}$`, "u").test(line)),
            `the summary of the rows of PostgreSQL ${String(database.version)} ${what}: ${summary.join(" / ")}`,
          )
          .toBe(true);
      } finally {
        // Emptied and deleted while the next restore runs; awaited before the trial looks for what is left.
        if (found !== undefined) removals.push(wipeAndRemove(owner, found.postgresId, `${name}--wipe`));
      }
      return read;
    };

    try {
      // Dokploy gives the member's key the shared variables of the project and of the environment with a database,
      // which the adapter resolves the references of its env with.
      const shown = await trial.member.get("postgres.one", { postgresId: trial.databases[0]?.postgresId ?? "" });
      const environment = (shown as { environment?: { env?: unknown; project?: { env?: unknown } } }).environment;
      const fields = {
        environment: environment !== undefined && "env" in environment,
        project: environment?.project !== undefined && "env" in environment.project,
      };
      report.push(
        `postgres.one to the member: environment.env ${fields.environment ? "given" : "missing"}, ` +
          `environment.project.env ${fields.project ? "given" : "missing"}`,
      );
      expect.soft(fields, "the shared variables postgres.one gives the member").toEqual({
        environment: true,
        project: true,
      });

      const commands = await trial.sql(
        trial.databases,
        "SELECT current_setting('archive_mode') || ' ' || current_setting('archive_command')",
        `${prefix}sql-show`,
      );
      for (const database of trial.databases) {
        expect(commands.get(database.version), `the archive_command of PostgreSQL ${String(database.version)}`).toBe(
          `on ${ARCHIVE_COMMAND}`,
        );
      }

      // The first chain: a minute between two writes; then, for the second, a full backup asked of each database as
      // soon as that minute is written.
      // The restores come after both, as a restore to a minute of the first chain may read log the agent uploaded
      // after the second began.
      let first: { target: Date; after: Map<number, Date> } | undefined;
      let second: { target: Date; after: Map<number, Date> } | undefined;
      let askedSecond = false;
      const askSecond = async (): Promise<void> => {
        askedSecond = true;
        for (const database of trial.databases) database.fullBackupRequest = `second-${run}`;
        trial.log("Asking each database for a full backup");
        await trial.configure(`configure${run}`);
      };
      await phases.run(
        "first-chain",
        async () => {
          first = await aroundMinute(trial, `${prefix}sql-m1`);
          // The second chain asked for as soon as the minute is written, while its log reaches the bucket: both of its
          // writes come before the request, in the first chain.
          await Promise.all([
            reached(trial, first.after, "the first chain"),
            phases.has("second-chain") ? askSecond() : Promise.resolve(),
          ]);
        },
        "its minute",
      );
      await phases.run(
        "second-chain",
        async () => {
          if (!askedSecond) await askSecond();
          for (const database of trial.databases) {
            await waitFor(
              `PostgreSQL ${String(database.version)} to have a second chain with its full backup`,
              async () => {
                const chains = await trial.chains(database);
                return chains.length === 2 && chains.every((chain) => chain.backups.length > 0) ? chains : undefined;
              },
              { timeoutMs: 1_800_000, everyMs: 10_000 },
            );
          }
          second = await aroundMinute(trial, `${prefix}sql-m2`);
          await reached(trial, second.after, "the second chain");
          for (const database of trial.databases) {
            const chains = await trial.chains(database);
            report.push(
              `PostgreSQL ${String(database.version)}: ${String(chains.length)} chains, ` +
                `${String((await trial.window(database)).ranges.length)} range(s)`,
            );
          }
        },
        "its minute",
      );

      // Each version, to a minute of each chain, and PostgreSQL 17 to a minute only the current segment holds, at
      // once. Whether the minute of the first chain is read up to log the agent uploaded after the second chain began,
      // encrypted with its key, depends on when its segment was completed: the tool's tests prove that path
      // (restore-cli), and the trial says which versions played it.
      await Promise.all([
        phases.run(
          "first-chain",
          async () => {
            const target = first?.target;
            if (target === undefined) throw new Error("The first chain has no minute to restore to.");
            await Promise.all(
              trial.databases.map((database) =>
                restoring(() => restoreAndCheck(database, target, "in the first chain")),
              ),
            );
          },
          "its restores",
        ),
        phases.run(
          "second-chain",
          async () => {
            const target = second?.target;
            if (target === undefined) throw new Error("The second chain has no minute to restore to.");
            await Promise.all(
              trial.databases.map((database) =>
                restoring(() => restoreAndCheck(database, target, "in the second chain")),
              ),
            );
          },
          "its restores",
        ),
        // A minute only the current segment holds: restored as soon as the window reaches it, before the segment is
        // complete, without waiting for a place among the restores of the chains.
        phases
          .run("current-segment", async () => {
            const seventeen = trial.databases.find((database) => database.version === 17);
            if (seventeen === undefined) throw new Error("No PostgreSQL 17.");
            const current = await aroundMinute(trial, `${prefix}sql-m3`);
            await reached(trial, current.after, "the current segment");
            // What the tool read, when it read it: the copy is checked above to hold the minute's rows.
            const partial = await restoreAndCheck(seventeen, current.target, "in the current segment");
            expect
              .soft(partial?.last, "the last segment the restore to a minute of the current segment reads")
              .toBe("current");
          })
          // Its place goes to the chains' restores once its own is over, or when the run does not play it.
          .finally(() => {
            restoring.widen();
          }),
      ]);
      if (phases.has("second-chain")) {
        const crossing = opened.filter((item) => item.keys.length === 2).map((item) => item.what);
        report.push(
          `Chain keys opened: ${opened.map((item) => `${item.what}: ${item.keys.join(" ")}`).join("; ")}`,
          `Restores across the change of chain, both keys opened: ${crossing.length === 0 ? "none" : crossing.join("; ")}`,
        );
      }

      // An object changed in the bucket: the full backup the restore starts from, its size kept.
      await phases.run("changed-object", async () => {
        const sixteen = trial.databases.find((database) => database.version === 16);
        if (sixteen === undefined) throw new Error("No PostgreSQL 16.");
        let target = second?.target ?? first?.target;
        if (target === undefined) {
          const own = await aroundMinute(trial, `${prefix}sql-m4`);
          await reached(trial, own.after, "the minute of the changed object");
          target = own.target;
        }
        const tampered = (await sourceOf(trial, sixteen, target)).backups[0]?.object;
        if (tampered === undefined) throw new Error("No backup to change.");
        const bytes = await readObjectBytes(trial.storage, tampered.key, tampered.size + 1);
        if (bytes === undefined) throw new Error("The backup is not in the bucket.");
        const changed = Uint8Array.from(bytes);
        const middle = Math.floor(changed.length / 2);
        changed[middle] = (changed[middle] ?? 0) ^ 0xff;
        await trial.storage.put(tampered.key, changed);
        const id = procedureId(`${trial.step}tamper${run}`);
        let refused: Run;
        try {
          refused = await runTool(trial, [
            "--database",
            sixteen.details.name,
            "--repository-database",
            sixteen.id,
            "--target",
            minuteText(target),
            "--id",
            id,
            "--agent-image",
            trial.image,
            "--clean-up",
          ]);
        } finally {
          await trial.storage.put(tampered.key, bytes);
        }
        jobLogs.push(...refused.jobLogs);
        toolLines.push(...refused.lines);
        expect.soft(refused.jobLogs.length, "the jobs' logs of the restore from a changed object").toBeGreaterThan(0);
        const startedCopy = refused.lines.some((line) => line.startsWith("step start:"));
        const blocked = refused.lines.find((line) => line.startsWith("restore blocked: "));
        // The fetch task refuses the object: by its digest, or sooner, when its decryption fails on the changed bytes.
        const verdict = refused.jobLogs.find((line) => line.includes("could not be fetched, or did not verify"));
        report.push(
          `Changed object: exit ${String(refused.code)}, copy started ${String(startedCopy)}; ` +
            `${refused.lines.filter((line) => /^(restore|clean-up) /u.test(line)).join("; ")}; ` +
            `the fetch task: ${verdict === undefined ? "no refusal" : trial.search.masked([verdict]).join("")}`,
        );
        expect.soft(refused.code, "the restore from a changed object").toBe(1);
        expect.soft(startedCopy, "the copy started from a changed object").toBe(false);
        expect.soft(blocked, "the restore from a changed object stops at the fill").toMatch(/\(blocked at fill: /u);
        expect.soft(verdict, "the fetch task refuses the changed object").toBeDefined();
        expect
          .soft(await copyOf(trial, owner, sixteen, restoredName(id)), "the copy of the refused restore")
          .toBeUndefined();
      });

      // No job and no copy left, no secret in the jobs' logs.
      const removed = await Promise.allSettled(removals);
      for (const result of removed) {
        if (result.status === "rejected") {
          expect.soft(String(result.reason), "the removal of a restored copy").toBe("");
        }
      }
      const left = [
        ...(await servicesOf(owner, trial.environmentId, "compose")),
        ...(await servicesOf(owner, trial.environmentId, "postgres")),
      ]
        .map((service) => text(service, "name"))
        .filter((name) => name.startsWith(`pitrus-restore-${trial.step}`));
      report.push(`Jobs and copies left: ${String(left.length)}`, `Job log lines searched: ${String(jobLogs.length)}`);
      expect.soft(left, "jobs and copies left").toEqual([]);
      const search = new SecretSearch([...trial.secrets, ...keys.values()]);
      expect.soft(search.leaks("the jobs' logs", jobLogs)).toEqual([]);
      expect.soft(search.leaks("what the tool printed", toolLines)).toEqual([]);
      expect.soft(search.leaks("what the trial printed", trial.printed)).toEqual([]);
    } catch (error) {
      const lines = await trial.agentLogs().catch(() => []);
      console.log(`The agent's last lines:\n${trial.search.masked(lines.slice(-80)).join("\n")}`);
      throw error;
    } finally {
      await Promise.allSettled(removals);
      console.log(`\n${[...report, ...phases.summary()].join("\n")}`);
      await putAway(scenario);
    }
    phases.finish();
  },
);

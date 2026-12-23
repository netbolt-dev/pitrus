// `pnpm --filter @pitrus/live long-chain`: a restore to a late minute of a long chain, made of real log on a small
// database (docs/adr/0040). Dokploy deploys a compose service through shell commands the kernel bounds; a restore's
// job once carried its lists, and failed past about 280 objects. A PostgreSQL 18 database of about 100 MB, protected
// by one agent, has its rows updated whole until it wrote PITRUS_LONG_CHAIN_LOG_MB of log (7,000 by default, some 440
// full segments), then is restored to a later minute with `apps/restore-cli`. It checks that the download read more
// objects than PITRUS_LONG_CHAIN_OBJECTS (400 by default), that every job's compose stays under the adapter's limit,
// and that the copy holds every row. The free disk of the server is read first, by a probe job deployed there, and the
// trial does not start without PITRUS_LONG_CHAIN_FREE_GIB (20 by default). To replay at each release of Dokploy
// Pitrus supports, on the panel or on a remote server (PITRUS_LIVE_SERVER).
import { randomBytes } from "node:crypto";

import { AGENT_DELAYS, delayVariables, procedureId, restoredName } from "@pitrus/core";
import { MAX_COMPOSE_BYTES } from "@pitrus/platform-dokploy";
import { expect, it } from "vitest";

import { CAPACITY_SCRIPT, parseCapacity } from "../src/capacity.js";
import { composeService, deleteCompose, onServer, runOnce } from "../src/compose.js";
import { wipeAndRemove } from "../src/databases.js";
import { record, records, servicesOf, text, waitFor } from "../src/dokploy.js";
import { SecretSearch } from "../src/secrets.js";
import { aroundMinute, chainKeys, copyOf, minuteText, runTool } from "./restoring.js";
import { putAway, setUpAgent } from "./scenario.js";

const LOG_MB = Number(process.env.PITRUS_LONG_CHAIN_LOG_MB ?? "7000");
const OBJECTS = Number(process.env.PITRUS_LONG_CHAIN_OBJECTS ?? "400");
const FREE_GIB = Number(process.env.PITRUS_LONG_CHAIN_FREE_GIB ?? "20");
const ROWS = 100_000;
const GIB = 1024 ** 3;
/** The last line of the fetch task, which counts the objects it downloaded. */
const FETCHED = "Every object of the restore is in the work volume";

it("restores a long chain of real log to a late minute", { timeout: 3 * 3_600_000 }, async () => {
  // Its names and its folder of the bucket are a lane's: the default prefix belongs to another step.
  if (process.env.PITRUS_LIVE_PREFIX === undefined) {
    throw new Error("Give PITRUS_LIVE_PREFIX, a lane of its own such as s12f-: the default prefix is another step's.");
  }
  const scenario = await setUpAgent([18], {
    beforeActivation: (trial) => {
      trial.extraSettings.push(
        ...delayVariables(AGENT_DELAYS, { stateEvery: 10_000, currentSegmentEvery: 10_000, indexPartEvery: 10_000 }),
      );
      return Promise.resolve();
    },
  });
  const { owner, trial, prefix } = scenario;
  const report: string[] = [];
  const database = trial.databases[0];
  if (database === undefined) throw new Error("No database.");
  /** The disk of Docker's volumes on the trial's server, read by a probe job deployed there and deleted after. */
  const disk = async (when: string): Promise<number> => {
    const logs = await runOnce(trial.member, {
      environmentId: trial.environmentId,
      ...onServer(trial.serverId),
      name: `${prefix}disk-${when}`,
      description: `Pitrus ${trial.step.toUpperCase()}: reads the disk of the server of the trial, deleted after`,
      composeFile: [
        "services:",
        "  probe:",
        '    image: "postgres:18"',
        '    restart: "no"',
        `    entrypoint: ["sh", "-c", ${JSON.stringify(CAPACITY_SCRIPT.replaceAll("$", "$$$$"))}]`,
        '    volumes: ["probe:/pitrus-probe"]',
        "volumes:",
        "  probe: {}",
        "",
      ].join("\n"),
      container: "probe",
      timeoutMs: 600_000,
    });
    const { diskAvailable, diskTotal } = parseCapacity(logs);
    report.push(
      `Disk ${when}: ${(diskAvailable / GIB).toFixed(1)} GiB free of ${(diskTotal / GIB).toFixed(1)} GiB ` +
        `(${trial.serverId === undefined ? "panel" : "remote server"})`,
    );
    return diskAvailable;
  };
  try {
    if ((await disk("before")) < FREE_GIB * GIB) {
      throw new Error(`Less than ${String(FREE_GIB)} GiB free on the server: the trial does not start.`);
    }
    const written = Date.now();
    await trial.sql(
      [database],
      "CREATE TABLE IF NOT EXISTS long_chain (n integer PRIMARY KEY, pad text); " +
        `INSERT INTO long_chain SELECT i, repeat(md5(i::text), 31) FROM generate_series(1, ${String(ROWS)}) i ` +
        "ON CONFLICT DO NOTHING; " +
        "CREATE TABLE IF NOT EXISTS long_chain_start AS SELECT pg_current_wal_lsn() AS lsn",
      `${prefix}sql-table`,
    );
    // Whole updates, each its own transaction, until the log written since the start passes the goal: full segments,
    // each its own object, where switches would give near-empty ones.
    let mb = 0;
    let rounds = 0;
    while (mb < LOG_MB) {
      const [done = "0"] = await trial.queries(
        [
          {
            database,
            sql:
              "UPDATE long_chain SET pad = repeat(md5(random()::text), 31); " +
              "SELECT (pg_current_wal_lsn() - lsn) / 1048576 FROM long_chain_start",
          },
        ],
        `${prefix}sql-update-${String(rounds)}`,
      );
      mb = Number(done.trim().split("\n").at(-1));
      if (!Number.isFinite(mb)) throw new Error("The log written was not read.");
      rounds++;
    }
    report.push(
      `${String(Math.round(mb))} MB of log in ${String(rounds)} updates, ` +
        `${String(Math.round((Date.now() - written) / 1000))} s`,
    );
    const { target, after } = await aroundMinute(trial, `${prefix}sql-minute`);
    const last = after.get(database.version) ?? new Date();
    const waited = Date.now();
    await waitFor(
      "the window to reach the write after the minute",
      async () => {
        const end = (await trial.window(database)).ranges.at(-1)?.end;
        return end !== undefined && end.getTime() >= last.getTime() - 1 ? true : undefined;
      },
      { timeoutMs: 1_800_000, everyMs: 10_000 },
    );
    report.push(`Window reached the minute after ${String(Math.round((Date.now() - waited) / 1000))} s`);
    const keys = await chainKeys(trial, database);
    const search = new SecretSearch([...trial.secrets, ...keys]);
    const id = procedureId(`${trial.step}r${randomBytes(2).toString("hex")}`);
    const name = restoredName(id);
    const ofRestore = (service: Parameters<typeof text>[0]): boolean =>
      text(service, "name").startsWith(`pitrus-restore-${trial.step}`);
    // What Dokploy deploys of each job of the restore, its file and its environment, read while the restore runs: a
    // job that ends well is deleted by the restore itself.
    const sizes = new Map<string, number>();
    const watch = { on: true };
    const watcher = (async () => {
      while (watch.on) {
        try {
          for (const job of (await servicesOf(owner, trial.environmentId, "compose")).filter(ofRestore)) {
            const full = record(await owner.get("compose.one", { composeId: text(job, "composeId") }), "compose");
            const bytes =
              Buffer.byteLength(typeof full.composeFile === "string" ? full.composeFile : "") +
              Buffer.byteLength(typeof full.env === "string" ? full.env : "");
            sizes.set(text(job, "name"), Math.max(bytes, sizes.get(text(job, "name")) ?? 0));
          }
        } catch {
          // A job deleted between the listing and its reading.
        }
        await new Promise((resolve) => setTimeout(resolve, 3_000));
      }
    })();
    const started = Date.now();
    const run = await runTool(trial, [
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
      "--keep-jobs",
    ]);
    watch.on = false;
    await watcher;
    for (const [job, bytes] of sizes) report.push(`Compose of ${job}: ${String(bytes)} bytes, file and environment`);
    report.push(
      `Restore to ${minuteText(target)}: exit ${String(run.code)}, ` +
        `${String(Math.round((Date.now() - started) / 1000))} s`,
    );
    console.log(`The tool's lines:\n${search.masked(run.lines.slice(-60)).join("\n")}`);
    const fetchedLine = run.jobLogs.find((line) => line.includes(FETCHED));
    // The line as the agent logs it, JSON, whatever a platform puts before it.
    const fetched =
      fetchedLine === undefined
        ? undefined
        : (JSON.parse(fetchedLine.slice(fetchedLine.indexOf("{"))) as { objects?: unknown });
    report.push(`Download: ${fetchedLine === undefined ? "no count" : search.masked([fetchedLine]).join("")}`);
    expect.soft(search.leaks("the jobs' logs", run.jobLogs)).toEqual([]);
    expect.soft(search.leaks("what the tool printed", run.lines)).toEqual([]);
    expect.soft(fetched?.objects, "the objects the download read").toBeGreaterThan(OBJECTS);
    expect.soft(sizes.size, "the jobs whose compose was read").toBeGreaterThan(0);
    for (const [job, bytes] of sizes) expect.soft(bytes, `the compose of ${job}`).toBeLessThan(MAX_COMPOSE_BYTES);
    // Each deployment of the restore's jobs and helpers kept by a failure, and the logs of those that failed, masked.
    for (const compose of (await servicesOf(owner, trial.environmentId, "compose")).filter(ofRestore)) {
      const deployments = records(
        await owner.get("deployment.allByCompose", { composeId: text(compose, "composeId") }),
      );
      for (const deployment of deployments) {
        report.push(`Deployment of ${text(compose, "name")}: ${text(deployment, "status")}`);
        if (text(deployment, "status") === "done") continue;
        const logs = await owner.get("deployment.readLogs", {
          deploymentId: text(deployment, "deploymentId"),
          tail: 200,
        });
        const lines = (typeof logs === "string" ? logs : JSON.stringify(logs)).split("\n");
        expect.soft(search.leaks("the deployment's log", lines)).toEqual([]);
        console.log(`The log of the deployment of ${text(compose, "name")}:\n${search.masked(lines).join("\n")}`);
      }
      await deleteCompose(owner, await composeService(owner, text(compose, "composeId"))).catch(() => undefined);
    }
    const found = await copyOf(trial, owner, database, name);
    if (found !== undefined) {
      if (run.code === 0) {
        const [rows = ""] = await trial.queries(
          [{ database: found.copy, sql: "SELECT count(*) FROM long_chain" }],
          `${prefix}sql-copy`,
        );
        report.push(`Copy: ${rows.trim()} rows, ${String(ROWS)} expected`);
        expect.soft(rows.trim(), "the rows of the copy").toBe(String(ROWS));
      }
      await wipeAndRemove(owner, found.postgresId, `${name}--wipe`);
    }
    await disk("after").catch((error: unknown) => report.push(`Disk after: not read (${String(error)})`));
    expect.soft(run.code, "the restore").toBe(0);
  } finally {
    console.log(`\n${report.join("\n")}`);
    await putAway(scenario);
  }
});

// `PITRUS_LIVE_SERVER=<name> pnpm --filter @pitrus/live s13`: Pitrus on a remote server attached to the test Dokploy
// (S13; ADR 0014, remote servers), named in Dokploy by PITRUS_LIVE_SERVER, under the prefix
// `${PITRUS_LIVE_PREFIX:-s13-}`. The agent's image is built on that server, and the receiver, a PostgreSQL 17 database
// of the person's, the agent and every job go there. With the member's key:
// - activation: the agent installed and the database activated by the core's procedures;
// - a backup: the database's window reaches its first write, in one chain, and the heartbeat reaches the receiver;
// - a restore to a minute with `apps/restore-cli`: the copy on the remote server, holding exactly the rows committed
//   before the minute;
// - a discarding ("Ranger") of the copy by the core's procedure, its data volume emptied by a job on that server;
// - no known secret in the jobs' logs, the tool's output, the agent's logs or what the trial printed.
// Everything is put away at the end: the agent, the receiver, the SQL runner, the run's objects of the bucket here,
// the services of the run by the global setup, which fails if anything is left.
import { randomBytes } from "node:crypto";

import { AGENT_DELAYS, delayVariables, discardPlan, procedureId, restoredName } from "@pitrus/core";
import { expect, it } from "vitest";

import { servicesOf, text, waitFor } from "../src/dokploy.js";
import { SecretSearch } from "../src/secrets.js";
import { liveServerName, readServerSecrets } from "../src/server.js";
import { aroundMinute, chainKeys, copyOf, minuteText, runTool } from "./restoring.js";
import { putAway, receivedByReceiver, setUpAgent } from "./scenario.js";

/** One version: what S13 proves is the server, which the versions of S10 and S11 already cover on the panel's. */
const VERSION = 17;

/** The agent's rhythms in this trial, as in `restore`: its window reaches a minute sooner. */
const DELAYS = { stateEvery: 10_000, currentSegmentEvery: 10_000, indexPartEvery: 10_000 };

it(
  "protects, backs up, restores to a minute and discards a database on a remote server",
  { timeout: 5_400_000 },
  async () => {
    if (liveServerName() === undefined) {
      throw new Error("PITRUS_LIVE_SERVER names the remote server of the test Dokploy this trial runs on.");
    }
    const scenario = await setUpAgent([VERSION], {
      beforeActivation: (trial) => {
        trial.extraSettings.push(...delayVariables(AGENT_DELAYS, DELAYS));
        return Promise.resolve();
      },
    });
    const { owner, receiver, trial, prefix } = scenario;
    const report: string[] = [];
    const jobLogs: string[] = [];
    const toolLines: string[] = [];
    try {
      const [database] = trial.databases;
      if (database === undefined) throw new Error("No database.");
      const serverId = trial.serverId;
      if (serverId === undefined) throw new Error("The trial is not on a remote server.");
      // What Dokploy holds of the server and Pitrus must never show, searched for at the end, never printed.
      const serverSecrets = await readServerSecrets(owner, serverId, database.postgresId);
      report.push(`Secrets of the server searched for: ${serverSecrets.map((secret) => secret.what).join(", ")}`);
      // Their names only: a failed expectation prints what it compared. The address always; the token of the
      // monitoring only once its owner set the monitoring up, which Dokploy leaves empty until then.
      expect
        .soft(
          serverSecrets.map((secret) => secret.what),
          "the server's address, read by the owner",
        )
        .toContain("the remote server's address");

      // Activation: the database, its agent and its server, as the adapter reads them.
      const agent = await trial.agentService();
      report.push(
        `Server: ${database.details.serverName ?? "(no name)"}; database on it ${String(database.details.server === serverId)}, ` +
          `agent on it ${String(agent.serverId === serverId)}`,
      );
      expect.soft(database.details.server, "the database's server").toBe(serverId);
      expect.soft(database.details.serverName, "the name of the database's server").toBe(liveServerName());
      expect.soft(agent.serverId, "the agent's server").toBe(serverId);

      // A backup: `setUpAgent` waited for the window to reach the first write, in one chain; and the heartbeat.
      const chains = await trial.chains(database);
      const backups = chains.reduce((sum, chain) => sum + chain.backups.length, 0);
      report.push(`Backup: ${String(chains.length)} chain(s), ${String(backups)} backup(s)`);
      expect.soft(backups, "the backups of the database").toBeGreaterThan(0);
      const { heartbeats, alerts } = await receivedByReceiver(receiver);
      report.push(`Receiver: ${String(heartbeats.length)} heartbeats, ${String(alerts.length)} alerts`);
      for (const line of trial.search.printable("Alert", alerts)) trial.log(line);
      expect.soft(heartbeats.length, "heartbeats from the remote server").toBeGreaterThan(0);
      expect.soft(alerts.length, "alerts received").toBe(0);

      // A restore to a minute, with the tool, next to the original on its server.
      const { target, after } = await aroundMinute(trial, `${prefix}sql-minute`);
      const last = after.get(VERSION);
      if (last === undefined) throw new Error("No write after the minute.");
      await waitFor(
        "the window to reach the write after the minute",
        async () => {
          const end = (await trial.window(database)).ranges.at(-1)?.end;
          return end !== undefined && end.getTime() >= last.getTime() - 1 ? true : undefined;
        },
        { timeoutMs: 900_000, everyMs: 10_000 },
      );
      const keys = await chainKeys(trial, database);
      const id = procedureId(`${trial.step}r${randomBytes(2).toString("hex")}`);
      const name = restoredName(id);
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
      ]);
      jobLogs.push(...run.jobLogs);
      toolLines.push(...run.lines);
      const found = await copyOf(trial, owner, database, name);
      report.push(
        `Restore to ${minuteText(target)}: exit ${String(run.code)}, ${String(Math.round((Date.now() - started) / 1000))} s`,
      );
      expect.soft(run.code, "the restore on the remote server").toBe(0);
      if (run.code !== 0) trial.log(`The tool's last lines:\n${trial.search.masked(run.lines.slice(-40)).join("\n")}`);
      expect.soft(found?.copy.details.server, "the copy's server").toBe(serverId);
      if (found !== undefined && run.code === 0) {
        const at = target.toISOString();
        const [fromOriginal = "", fromCopy = ""] = await trial.queries(
          [
            { database, sql: `SELECT count(*) FILTER (WHERE at < '${at}'), count(*) FROM rows` },
            { database: found.copy, sql: "SELECT count(*) FROM rows" },
          ],
          `${prefix}sql-check-${id}`,
        );
        const [expected = "", total = ""] = fromOriginal.split("|");
        report.push(`Copy: ${fromCopy} rows, ${expected} committed before the minute, ${total} in the original`);
        expect.soft(fromCopy, "the rows of the copy").toBe(expected);
        expect.soft(Number(total)).toBeGreaterThan(Number(expected));
      }

      // Discarding the copy, as the person does it: the core's procedure, confirmed by its name.
      if (found !== undefined) {
        await trial.run(
          discardPlan({ id: procedureId(`${id}d`), database: { name, working: false } }),
          1_200_000,
          name,
        );
        const gone = (await trial.session.listDatabases()).every((item) => item.name !== name);
        report.push(`Discard: copy gone ${String(gone)}`);
        expect.soft(gone, "the copy discarded").toBe(true);
      }

      // Nothing of the restore left, and no secret in what was read.
      const left = [
        ...(await servicesOf(owner, trial.environmentId, "compose")),
        ...(await servicesOf(owner, trial.environmentId, "postgres")),
      ]
        .map((service) => text(service, "name"))
        .filter((service) => service.startsWith(`pitrus-restore-${trial.step}`));
      report.push(`Jobs and copies left: ${String(left.length)}`);
      expect.soft(left, "jobs and copies left").toEqual([]);
      const search = new SecretSearch([...trial.secrets, ...keys, ...serverSecrets]);
      expect.soft(search.leaks("the jobs' logs", jobLogs)).toEqual([]);
      expect.soft(search.leaks("what the tool printed", toolLines)).toEqual([]);
      expect.soft(search.leaks("the agent's logs", await trial.allAgentLogs())).toEqual([]);
      expect.soft(search.leaks("what the trial printed", trial.printed)).toEqual([]);
      expect.soft(search.leaks("the trial's report", report)).toEqual([]);
    } catch (error) {
      const lines = await trial.agentLogs().catch(() => []);
      console.log(`The agent's last lines:\n${trial.search.masked(lines.slice(-80)).join("\n")}`);
      throw error;
    } finally {
      console.log(`\n${report.join("\n")}`);
      await putAway(scenario);
    }
  },
);

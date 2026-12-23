// `pnpm --filter @pitrus/live agent`: the end criterion of S10 on the test Dokploy. One agent, built
// from the commit, tracks five databases, PostgreSQL 15 to 19, activated by the core's procedures with the member's
// key; restarted by Dokploy in one order, then in the other, the agent and the databases go on without a false alert
// and without a gap, checked on S3 by the core's computations; the heartbeat reaches the receiver; an abandoned
// database keeps no slot; no known secret shows in a log; everything is put away (the global setup checks it).
import { randomBytes } from "node:crypto";

import { expect, it } from "vitest";

import { sleep, waitFor } from "../src/dokploy.js";
import { putAway, receivedByReceiver, restorable, setUpAgent } from "./scenario.js";

it("runs the agent on Dokploy through restarts, then abandons a database", { timeout: 10_800_000 }, async () => {
  const scenario = await setUpAgent();
  const { owner, receiver, trial } = scenario;
  const report: string[] = [];
  try {
    // The agent's CPU and memory, tracking five databases at rest.
    const samples: { cpuPercent: number; memoryMib: number }[] = [];
    for (let i = 0; i < 10; i++) {
      const sample = await trial.agentStats(owner);
      if (sample !== undefined) samples.push(sample);
      await sleep(20_000);
    }
    const peakMemory = Math.max(...samples.map((sample) => sample.memoryMib));
    const meanCpu = samples.reduce((sum, sample) => sum + sample.cpuPercent, 0) / Math.max(samples.length, 1);
    report.push(
      `Agent with five databases at rest: ${String(samples.length)} samples, CPU mean ${meanCpu.toFixed(2)} %, ` +
        `max ${Math.max(...samples.map((sample) => sample.cpuPercent)).toFixed(2)} %, memory max ${peakMemory.toFixed(1)} MiB`,
    );

    // Restarted in one order: the agent stops first and starts last.
    trial.log("Restart, first order: agent stopped, databases restarted, agent started");
    await trial.stopAgent();
    await trial.stopDatabases(trial.databases);
    await trial.startDatabases(trial.databases);
    await trial.startAgent();
    let writes = await trial.write(trial.databases, `${scenario.prefix}sql-order1`);
    await restorable(trial, writes, "first order");

    // Then in the other: the databases stop first, the agent starts while they are down.
    trial.log("Restart, second order: databases stopped, agent restarted, databases started");
    await trial.stopDatabases(trial.databases);
    await trial.stopAgent();
    await trial.startAgent();
    await sleep(60_000);
    await trial.startDatabases(trial.databases);
    writes = await trial.write(trial.databases, `${scenario.prefix}sql-order2`);
    await restorable(trial, writes, "second order");

    // No false alert, and the heartbeat.
    const { alerts, heartbeats } = await receivedByReceiver(receiver);
    report.push(`Receiver: ${String(heartbeats.length)} heartbeats, ${String(alerts.length)} alerts`);
    // An alert's body comes from the agent: printed masked, and counted rather than compared, whose diff would print it.
    for (const line of trial.search.printable("Alert", alerts)) trial.log(line);
    expect.soft(heartbeats.length).toBeGreaterThan(0);
    expect.soft(alerts.length, "alerts received").toBe(0);

    // A database abandoned: the deactivation, then its slot gone.
    const abandoned = trial.databases.find((database) => database.version === 19);
    if (abandoned === undefined) throw new Error("No PostgreSQL 19.");
    trial.log("Deactivating PostgreSQL 19");
    // The deactivation waits until the agent's state says it released what the database held for it.
    let deactivated = false;
    try {
      await trial.deactivate(abandoned, 900_000);
      deactivated = true;
      report.push("Deactivation of PostgreSQL 19: finished");
    } catch (error) {
      report.push(`Deactivation of PostgreSQL 19: ${(error as Error).message.split("\n")[0] ?? ""}`);
    }
    expect.soft(deactivated, "the deactivation of PostgreSQL 19 finishes").toBe(true);
    const slots = await waitFor(
      "the slot of the abandoned database to go",
      async () => {
        const current = await trial.slots(
          trial.databases,
          `${scenario.prefix}sql-slots-${randomBytes(2).toString("hex")}`,
        );
        return current.get(19) === "none" ? current : undefined;
      },
      { timeoutMs: 600_000, everyMs: 30_000 },
    );
    report.push(`Slots: ${[...slots].map(([version, status]) => `${String(version)} ${status}`).join(", ")}`);
    for (const [version, status] of slots) {
      if (version !== 19) expect.soft(status, `the slot of PostgreSQL ${String(version)}`).not.toBe("none");
    }
    const closed = await trial.chains(abandoned);
    report.push(
      `Chains of PostgreSQL 19: ${String(closed.length)}, closed: ${String(closed.filter((chain) => chain.closed).length)}`,
    );

    // The repository verifies whole.
    const verified = await trial.verify();
    report.push(`Repository: ${String(verified.issues.length)} issue(s)`);
    expect.soft(verified.issues).toEqual([]);

    // No known secret in the logs of the agent, of the receiver, or of the trial.
    const agentLogs = await trial.allAgentLogs();
    const receiverLogs = await receiver.logs();
    report.push(
      `Logs searched: agent ${String(agentLogs.length)} lines, receiver ${String(receiverLogs.length)} lines`,
    );
    const notable = agentLogs.filter((line) => /"level":"(warn|error)"/u.test(line));
    report.push(
      `The agent's warnings and errors (${String(notable.length)}):`,
      ...trial.search.masked(notable).map((line) => line.slice(0, 400)),
    );
    // Each finding names the secret and the line's number, never the line: a failure prints no secret.
    expect.soft(trial.search.leaks("the agent's logs", agentLogs)).toEqual([]);
    expect.soft(trial.search.leaks("the receiver's logs", receiverLogs)).toEqual([]);
    expect.soft(trial.search.leaks("what the trial printed", trial.printed)).toEqual([]);
    expect.soft(agentLogs.filter((line) => line.includes('"level":"error"')).length).toBe(0);

    // No full backup that failed, and no FATAL line in the databases' own logs.
    const failedBackups = agentLogs.filter((line) => line.includes("The backup failed")).length;
    report.push(`Full backups that failed: ${String(failedBackups)}`);
    expect.soft(failedBackups, "full backups that failed").toBe(0);
    for (const [version, lines] of await trial.databaseLogs()) {
      const fatal = lines.filter((line) => /\bFATAL\b/u.test(line));
      report.push(
        `PostgreSQL ${String(version)}: ${String(lines.length)} log lines, ${String(fatal.length)} FATAL`,
        ...trial.search.masked(fatal).map((line) => `  ${line.slice(0, 300)}`),
      );
      expect.soft(trial.search.leaks(`the log of PostgreSQL ${String(version)}`, lines)).toEqual([]);
      expect.soft(fatal.length, `FATAL lines of PostgreSQL ${String(version)}`).toBe(0);
    }
  } catch (error) {
    const lines = await trial.agentLogs().catch(() => []);
    console.log(`The agent's last lines:\n${trial.search.masked(lines.slice(-80)).join("\n")}`);
    throw error;
  } finally {
    console.log(`\n${report.join("\n")}`);
    await putAway(scenario);
  }
});

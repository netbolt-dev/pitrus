// `pnpm --filter @pitrus/live reboot`: V8, the agent and its databases through a full restart of the test server. It
// sets the agent up with five databases, then asks for the server to be restarted, which only a person can do (the
// tools never reach the server but through Dokploy's API), and waits: once Dokploy's API stops answering for 30 s in a
// row, then answers again, it requires the proof of the restart, the receiver started once more; then it checks that
// every database came back with its log whole, that the agent sent its heartbeat again and no alert, and puts
// everything away. One command, run while the person restarts the server. The panel's server only: it knows the
// restart by Dokploy's API going down, which a restart of a remote server (PITRUS_LIVE_SERVER) does not do.
import { expect, it } from "vitest";

import { sleep, waitFor } from "../src/dokploy.js";
import { receiverStarts, waitForStreak } from "../src/restart.js";
import { liveServerName } from "../src/server.js";
import { putAway, receivedByReceiver, restorable, setUpAgent } from "./scenario.js";

/** How long the trial waits for the server to go down once it asked for the restart. */
const WAIT_FOR_RESTART_MS = Number(process.env.PITRUS_REBOOT_WAIT_MINUTES ?? "60") * 60_000;

it("keeps the agent and its databases through a restart of the server", { timeout: 14_400_000 }, async () => {
  if (liveServerName() !== undefined) {
    throw new Error(
      "reboot runs on the panel's server only: it sees the restart by Dokploy's API going down. Run it without " +
        "PITRUS_LIVE_SERVER.",
    );
  }
  const scenario = await setUpAgent();
  const { member, receiver, trial } = scenario;
  try {
    const answers = async (): Promise<boolean> =>
      member.get("project.all", {}).then(
        () => true,
        () => false,
      );
    const startsBefore = receiverStarts(await receiver.logs());
    trial.log(
      "\n>>> Restart the test server now (from the host's panel, or `reboot` as root). " +
        `The trial waits up to ${String(WAIT_FOR_RESTART_MS / 60_000)} minutes for it to go down.\n`,
    );
    const clock = { sleep, now: () => Date.now() };
    await waitForStreak("the test server to go down", answers, false, {
      streak: 6,
      everyMs: 5_000,
      timeoutMs: WAIT_FOR_RESTART_MS,
      ...clock,
    });
    const down = new Date();
    trial.log(`Dokploy's API stopped answering at ${down.toISOString()}.`);
    await waitForStreak("the test server to come back", answers, true, {
      streak: 3,
      everyMs: 10_000,
      timeoutMs: 1_800_000,
      ...clock,
    });
    trial.log(`Dokploy's API answers again since ${new Date().toISOString()}.`);
    // The proof that the server restarted, not Dokploy alone nor the network: Docker started the receiver again.
    await waitFor(
      "the receiver to start again, the proof that the server restarted",
      async () => (receiverStarts(await receiver.logs()) > startsBefore ? true : undefined),
      { timeoutMs: 600_000, everyMs: 10_000 },
    );
    trial.log("The receiver started again: the server restarted.");
    // Docker starts the services again on its own; the writes wait for each database to answer.
    await sleep(60_000);
    const writes = await trial.write(trial.databases, `${scenario.prefix}sql-reboot`);
    await restorable(trial, writes, "the restart of the server");

    const { alerts, heartbeats } = await receivedByReceiver(receiver);
    const after = heartbeats.filter((time) => time > down);
    trial.log(
      `Receiver: ${String(heartbeats.length)} heartbeats, ${String(after.length)} after the restart, ${String(alerts.length)} alerts`,
    );
    // An alert's body comes from the agent: printed masked, and counted rather than compared, whose diff would print it.
    for (const line of trial.search.printable("Alert", alerts)) trial.log(line);
    expect.soft(after.length).toBeGreaterThan(0);
    expect.soft(alerts.length, "alerts received").toBe(0);

    const verified = await trial.verify();
    expect.soft(verified.issues).toEqual([]);
    const agentLogs = await trial.allAgentLogs();
    // Each finding names the secret and the line's number, never the line: a failure prints no secret.
    expect.soft(trial.search.leaks("the agent's logs", agentLogs)).toEqual([]);
    expect.soft(trial.search.leaks("the receiver's logs", await receiver.logs())).toEqual([]);
    expect.soft(trial.search.leaks("what the trial printed", trial.printed)).toEqual([]);
  } finally {
    await putAway(scenario);
  }
});

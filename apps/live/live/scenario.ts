// What the trials of the agent on the test Dokploy share: the image built from the commit, the receiver, the person's
// five databases given to the member, the agent installed and each database activated by the core's procedures; then,
// at each stage, the restore window of each database read from the bucket; and the objects of the run deleted at the
// end. The services are deleted by the global setup, even after a failure.
import { randomBytes } from "node:crypto";

import { expect } from "vitest";

import { type LiveClient, memberClient, ownerClient, readTestAccess } from "../src/access.js";
import { emptyStorage, stepBucketPrefix, testBucket } from "../src/bucket.js";
import { describeChains, scheduledChains } from "../src/chain-report.js";
import { createDatabase } from "../src/databases.js";
import { record, testEnvironment, waitFor } from "../src/dokploy.js";
import { AGENT_IMAGE, buildImage, onRemoteServer } from "../src/image.js";
import { liveServer } from "../src/server.js";
import { Receiver } from "../src/receiver.js";
import { stepPrefix, stepWord } from "../src/step.js";
import { AgentTrial } from "../src/trial.js";

/** The versions of PostgreSQL the agent tracks at once. */
export const VERSIONS = [15, 16, 17, 18, 19];

export interface Scenario {
  /** The step's prefix (`s10-`), which starts the name of every service the scenario creates. */
  readonly prefix: string;
  readonly owner: LiveClient;
  readonly member: LiveClient;
  readonly receiver: Receiver;
  readonly trial: AgentTrial;
}

/**
 * Builds the image, deploys the receiver, creates the databases, installs the agent and activates each database. `args`
 * gives the arguments of each version's start-up, and `beforeActivation` changes the databases before their
 * activation, as the person did. `together` activates the databases at once, the agent redeployed once for all
 * (`AgentTrial.activateTogether`), instead of one after the other.
 */
export async function setUpAgent(
  versions: readonly number[] = VERSIONS,
  options: {
    readonly args?: (version: number) => readonly string[];
    readonly beforeActivation?: (trial: AgentTrial) => Promise<void>;
    readonly together?: boolean;
    /** How often the agent starts a chain on its schedule, when a trial shortens it: such a chain is expected. */
    readonly fullBackupEvery?: number;
  } = {},
): Promise<Scenario> {
  const prefix = stepPrefix();
  const access = readTestAccess();
  const owner = ownerClient(access);
  const member = memberClient(access);
  const environmentId = await testEnvironment(member);
  const bucket = testBucket(access);
  // On the remote server PITRUS_LIVE_SERVER names, if any: the image, the receiver, the databases, the agent and the
  // jobs, which reach one another by the `dokploy-network` of that server only.
  const serverId = await liveServer(owner, member);
  const recipe = serverId === undefined ? AGENT_IMAGE : onRemoteServer(AGENT_IMAGE, serverId);
  const built = await buildImage(access, member, environmentId, recipe, process.env.PITRUS_COMMIT);
  console.log(
    `Image ${built.image}, commit ${built.revision}${built.uncommittedChanges ? " (uncommitted changes left out)" : ""}` +
      (built.reused ? ", reused" : `, built in ${String(built.buildSeconds)} s`),
  );
  const receiver = await Receiver.deploy(member, environmentId, built.image, `${prefix}receiver`, serverId);
  const trial = await AgentTrial.start({
    access,
    member,
    environmentId,
    image: built.image,
    bucket,
    prefix: `${stepBucketPrefix(stepWord(prefix))}run-${randomBytes(4).toString("hex")}/`,
    receiver,
    step: stepWord(prefix),
    ...(serverId === undefined ? {} : { serverId }),
  });
  const scenario = { prefix, owner, member, receiver, trial };
  try {
    // The person's databases, given to the member: created and started at once, then added in order.
    const created = await Promise.all(
      versions.map(async (version) => {
        const name = `${prefix}db-${String(version)}`;
        const postgresId = await createDatabase(owner, member, {
          environmentId,
          ...(serverId === undefined ? {} : { serverId }),
          name,
          version,
          ...(options.args === undefined ? {} : { args: options.args(version) }),
        });
        await waitFor(
          `${name} to run`,
          async () => {
            const database = record(await member.get("postgres.one", { postgresId }), "database");
            return database.applicationStatus === "done" ? true : undefined;
          },
          { timeoutMs: 600_000 },
        );
        return { name, version, postgresId };
      }),
    );
    for (const { name, version, postgresId } of created) await trial.addDatabase(name, version, postgresId);
    // One service answers the trial's SQL from now on, instead of a job per query.
    await trial.startSqlRunner();
    // Within the try: what it deploys fails like the rest, and the scenario is put away.
    await options.beforeActivation?.(trial);
    // The agent installed, then each database activated: one agent for every database.
    trial.log("Installing the agent");
    await trial.install();
    if (options.together === true) {
      trial.log(
        `Activating PostgreSQL ${trial.databases.map((database) => String(database.version)).join(", ")} at once`,
      );
      await trial.activateTogether(trial.databases);
    } else {
      for (const database of trial.databases) {
        trial.log(`Activating PostgreSQL ${String(database.version)}`);
        await trial.activate(database);
      }
    }
    await restorable(
      trial,
      await trial.write(trial.databases, `${prefix}sql-first`),
      "activation",
      options.fullBackupEvery,
    );
  } catch (error) {
    await putAway(scenario);
    throw error;
  }
  return scenario;
}

/**
 * Waits until the restore window of each database still tracked reaches its last write, then checks that it is one
 * range of one chain: nothing lost, nothing started again, but for the chains a schedule of full backups every
 * `fullBackupEvery` started. When it is not, prints first what tells why: the agent's last lines, masked, and the chains
 * of each database.
 */
export async function restorable(
  trial: AgentTrial,
  writes: Map<number, Date>,
  what: string,
  fullBackupEvery?: number,
): Promise<void> {
  let explained = false;
  for (const database of trial.databases.filter((item) => !item.abandoned)) {
    const change = writes.get(database.version);
    if (change === undefined) continue;
    const window = await waitFor(
      `${what}: the window of PostgreSQL ${String(database.version)} to reach its last write`,
      async () => {
        const current = await trial.window(database);
        const last = current.ranges.at(-1);
        return last !== undefined && last.end.getTime() >= change.getTime() - 1 ? current : undefined;
      },
      { timeoutMs: 900_000, everyMs: 15_000 },
    );
    const chains = await trial.chains(database);
    const backups = chains.reduce((sum, chain) => sum + chain.backups.length, 0);
    const scheduled = scheduledChains(chains, fullBackupEvery).length;
    trial.log(
      `${what}: PostgreSQL ${String(database.version)}, ${String(window.ranges.length)} range(s), ` +
        `${String(chains.length)} chain(s)${scheduled === 0 ? "" : ` (${String(scheduled)} on the schedule)`}, ` +
        `${String(backups)} backup(s)`,
    );
    if (!explained && (window.ranges.length !== 1 || chains.length - scheduled !== 1)) {
      explained = true;
      await explain(trial, what);
    }
    expect.soft(window.ranges, `the window of PostgreSQL ${String(database.version)} after ${what}`).toHaveLength(1);
    expect
      .soft(
        chains.length - scheduled,
        `the chains of PostgreSQL ${String(database.version)} after ${what}, but the schedule's`,
      )
      .toBe(1);
  }
}

/** The alerts and heartbeats the receiver got. */
export async function receivedByReceiver(
  receiver: Receiver,
): Promise<{ readonly alerts: unknown[]; readonly heartbeats: Date[] }> {
  const received = await receiver.received();
  return {
    alerts: received.filter((item) => item.channel === "alert").map((item) => item.body),
    heartbeats: received.filter((item) => item.channel === "heartbeat").map((item) => new Date(item.time)),
  };
}

/**
 * Deletes the SQL runner; the agent, and waits until it is gone, since it writes its last state as it stops; then the
 * receiver; then every object of the run, and fails if any is left. The global setup deletes the other services.
 */
export async function putAway(scenario: Scenario): Promise<void> {
  await scenario.trial.stopSqlRunner().catch((error: unknown) => {
    console.log(`The SQL runner could not be put away: ${(error as Error).message}`);
  });
  await scenario.trial.deleteAgent();
  await scenario.receiver.delete().catch((error: unknown) => {
    console.log(`The receiver could not be deleted: ${(error as Error).message}`);
  });
  const deleted = await emptyStorage(scenario.trial.storage, "the run's folder of the bucket");
  console.log(`Deleted ${String(deleted)} objects of the run from the bucket; none is left.`);
}

/** Prints the agent's last lines, masked, and the chains of each database still tracked. */
async function explain(trial: AgentTrial, what: string): Promise<void> {
  const lines = await trial.agentLogs().catch((error: unknown) => [`(the agent's logs: ${(error as Error).message})`]);
  trial.log(`${what}: not one range of one chain. The agent's last lines:`);
  for (const line of trial.search.masked(lines.slice(-150))) trial.log(`  ${line}`);
  for (const database of trial.databases.filter((item) => !item.abandoned)) {
    trial.log(`${what}: the chains of PostgreSQL ${String(database.version)}:`);
    for (const line of describeChains(await trial.chains(database))) trial.log(`  ${line}`);
  }
}

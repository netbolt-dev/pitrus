// `pnpm --filter @pitrus/live monitoring`: the end criterion of S20 on the test Dokploy (ADR 0023).
// One agent, built from the commit, tracks four databases, PostgreSQL 16 to 19, and reaches the bucket through a
// tunnel the trial can stop; the interface's rounds run here, made of the core's functions, every minute, and their
// alerts go to the receiver through a job. While all goes well, nothing reaches the receiver but heartbeats. Then each
// failure of the architecture's section 3.6 is provoked, and its alert must reach the receiver: a database stopped,
// a capture refused, a full backup failing and overdue, log the database dropped, log it holds past a gibibyte, the
// storage cut off a running agent (uploads failing and late, the agent silent, its heartbeat stopped), a start-up
// the engine cannot read, and an object deleted from the repository. The failed backup of the tool belongs to S21. No
// known secret may show in a log, and everything is put away (the global setup checks it).
//
// Its delays are short (docs/adr/0031): the agent's through its settings, the interface's in its rounds here. Its
// phases play alone (src/phases.ts, `PITRUS_LIVE_ONLY=storage`), each with only the databases it needs; the failures
// of the agent that need no platform are proven in Docker too (apps/agent/test/failures.integration.test.ts).
import {
  AGENT_DELAYS,
  type Alert,
  type AlertKind,
  databasePrefix,
  delayVariables,
  deriveCertificationKey,
} from "@pitrus/core";
import { PostgresEngine } from "@pitrus/engine-postgres";
import { expect, it } from "vitest";

import { sleep, waitFor } from "../src/dokploy.js";
import { InterfaceRound, relayAlerts, type RoundResult, type WatchedDatabase } from "../src/interface-round.js";
import { Phases } from "../src/phases.js";
import { StorageProxy } from "../src/proxy.js";
import { type Received } from "../src/receiver.js";
import { stepPrefix } from "../src/step.js";
import type { TrialDatabase } from "../src/trial.js";
import { putAway, setUpAgent } from "./scenario.js";

/** The databases, by what the trial does to each. */
const STOPPED = 16;
const REFUSED = 17;
const DROPPED = 18;
const RETAINED = 19;

/** The agent's delays: a state every ten seconds, a failure alerting after a minute, log late after two. */
const AGENT = { stateEvery: 10_000, failureAlertAfter: 60_000, startupGrace: 60_000, uploadLagWarning: 120_000 };
/** The interface's: a round every fifteen seconds, an agent silent after two minutes, log late as the agent says. */
const INTERFACE = { roundEvery: 15_000, silentAfter: 120_000, uploadLagWarning: AGENT.uploadLagWarning };
/** A full backup due every four minutes, overdue two minutes later. */
const FULL_BACKUP_EVERY = "4m";
const FULL_BACKUP_MS = 240_000;
/**
 * The quiet phase: longer than every delay before an alert, the silence of an agent included, and than the schedule of
 * the full backups, so that one scheduled passes without an alert.
 */
const QUIET_MS = Math.max(INTERFACE.silentAfter, FULL_BACKUP_MS) + 60_000;
const MIB = 1024 * 1024;

/** SQL that writes that many mebibytes of log, and nothing in the tables. */
const emit = (mebibytes: number): string =>
  `SELECT count(pg_logical_emit_message(false, 'pitrus-s20', repeat('x', ${String(MIB)}))) ` +
  `FROM generate_series(1, ${String(mebibytes)})`;

const PHASES = ["quiet", "database-failures", "log", "storage", "startup", "object"] as const;
type Phase = (typeof PHASES)[number];

/** The databases each phase needs, and the alerts it must raise. */
const NEEDS: Readonly<Record<Phase, readonly number[]>> = {
  quiet: [STOPPED, REFUSED, DROPPED, RETAINED],
  "database-failures": [STOPPED, REFUSED],
  log: [DROPPED, RETAINED],
  storage: [STOPPED, RETAINED],
  startup: [STOPPED],
  object: [REFUSED],
};
const RAISES: Readonly<Record<Phase, readonly AlertKind[]>> = {
  quiet: [],
  "database-failures": ["database-unreachable", "capture-failing", "backup-failing", "backup-overdue"],
  log: ["log-lost", "log-retained"],
  storage: ["upload-failing", "upload-lag", "agent-silent"],
  startup: ["restore-refused"],
  object: ["repository-damaged"],
};

interface AlertSeen {
  readonly kind: AlertKind;
  readonly agent?: string;
  readonly database?: string;
  readonly time: Date;
  readonly from: "agent" | "interface";
}

/** Where an alert is: its database, else its agent, else the repository. */
function placeOf(alert: { readonly agent?: string; readonly database?: string }): string {
  return alert.database ?? (alert.agent === undefined ? "the repository" : `agent ${alert.agent}`);
}

/** What the interface's last round saw of each agent, to tell why an alert of the interface did not come. */
function interfaceView(latest: { readonly time: Date; readonly result: RoundResult } | undefined): string[] {
  if (latest === undefined) return ["The interface has not finished a round."];
  const { time, result } = latest;
  return [
    `The interface's last round, at ${time.toISOString()}: ` +
      (result.failing.map((alert) => `${alert.kind} ${placeOf(alert)}`).join(", ") || "nothing failing"),
    ...result.watch.agents.map((agent) => {
      const sighting = result.sightings[agent.agent];
      return (
        `  agent ${agent.agent}: state written ${agent.stateWritten?.toISOString() ?? "never"} by its clock, ` +
        `sequence ${sighting === undefined ? "none" : String(sighting.sequence)}, ` +
        `last change ${agent.lastChange.toISOString()} by the interface's, silent: ${agent.silent ? "yes" : "no"}`
      );
    }),
  ];
}

function alertsOf(received: readonly Received[], relayed: ReadonlySet<string>): AlertSeen[] {
  return received
    .filter((item) => item.channel === "alert")
    .flatMap((item) => {
      const body = item.body as { kind?: unknown; agent?: unknown; database?: unknown; time?: unknown } | undefined;
      if (typeof body?.kind !== "string") return [];
      const agent = typeof body.agent === "string" ? body.agent : undefined;
      const database = typeof body.database === "string" ? body.database : undefined;
      const time = typeof body.time === "string" ? body.time : item.time;
      return [
        {
          kind: body.kind as AlertKind,
          ...(agent === undefined ? {} : { agent }),
          ...(database === undefined ? {} : { database }),
          time: new Date(item.time),
          from: relayed.has(`${body.kind}/${database ?? ""}/${time}`) ? ("interface" as const) : ("agent" as const),
        },
      ];
    });
}

it("alerts on each failure, and on nothing while all goes well", { timeout: 3_600_000 }, async ({ task }) => {
  const prefix = stepPrefix();
  const phases = new Phases("monitoring", PHASES, { errors: () => task.result?.errors?.length ?? 0 });
  const versions = [STOPPED, REFUSED, DROPPED, RETAINED].filter((version) =>
    [...phases.selected].some((phase) => NEEDS[phase].includes(version)),
  );
  let proxy: StorageProxy | undefined;
  const deleteProxy = async (): Promise<void> => {
    await proxy?.delete().catch((error: unknown) => {
      console.log(`The tunnel could not be deleted: ${(error as Error).message}`);
    });
  };
  const scenario = await setUpAgent(versions, {
    // Its databases activated one after the other may take longer than the schedule: the first one's next chain comes.
    fullBackupEvery: FULL_BACKUP_MS,
    beforeActivation: async (trial) => {
      // The tunnel the storage phase cuts; without that phase, the agent reaches the bucket directly.
      if (phases.has("storage")) {
        proxy = await StorageProxy.deploy(
          trial.member,
          trial.environmentId,
          trial.image,
          `${prefix}proxy`,
          trial.serverId,
        );
        trial.extraSettings.push({ name: "HTTPS_PROXY", value: proxy.url }, { name: "NODE_USE_ENV_PROXY", value: "1" });
      }
      trial.extraSettings.push(
        // A short schedule, so that a full backup is due within the phases.
        { name: "PITRUS_FULL_BACKUP_EVERY", value: FULL_BACKUP_EVERY },
        // The agent's delays, written as the interface writes them.
        ...delayVariables(AGENT_DELAYS, AGENT),
      );
      // The database whose log the trial makes it drop keeps little of it for the agent.
      trial.activationEngines.set(DROPPED, new PostgresEngine({ maxSlotWalKeepSize: "64MB" }));
    },
  }).catch(async (error: unknown) => {
    // The set-up put its own services away; the tunnel is the trial's.
    await deleteProxy();
    throw error;
  });
  const { receiver, trial } = scenario;
  const report: string[] = [];
  const byVersion = (version: number): TrialDatabase => {
    const found = trial.databases.find((database) => database.version === version);
    if (found === undefined) throw new Error(`No PostgreSQL ${String(version)}.`);
    return found;
  };

  // The interface's rounds, every fifteen seconds, until the end.
  const round = new InterfaceRound(
    trial.storage,
    deriveCertificationKey(trial.master.privateKey).verifyingKey,
    trial.engine,
    INTERFACE,
  );
  const watched: WatchedDatabase[] = trial.databases.map((database) => ({
    agent: trial.agent,
    database: database.id,
    ref: database.details.ref,
  }));
  const failingAt: { time: Date; alerts: readonly Alert[] }[] = [];
  let latest: { readonly time: Date; readonly result: RoundResult } | undefined;
  const relayed = new Set<string>();
  let rounds = 0;
  let relays = 0;
  const rounding = { stopped: false };
  const loop = (async () => {
    while (!rounding.stopped) {
      const now = new Date();
      try {
        const result = await round.round(now, { session: trial.session, databases: watched }, async (due) => {
          trial.log(`Interface: ${due.map((alert) => `${alert.kind} ${placeOf(alert)}`).join(", ")}`);
          relays++;
          await relayAlerts(trial.member, {
            environmentId: trial.environmentId,
            ...(trial.serverId === undefined ? {} : { serverId: trial.serverId }),
            image: trial.image,
            name: `${prefix}relay-${String(relays)}`,
            address: receiver.url("alert", trial.alertToken),
            alerts: due,
          });
          for (const alert of due) relayed.add(`${alert.kind}/${alert.database ?? ""}/${alert.time.toISOString()}`);
        });
        rounds++;
        failingAt.push({ time: now, alerts: result.failing });
        latest = { time: now, result };
      } catch (error) {
        trial.log(`A round of the interface failed: ${trial.search.masked([(error as Error).message]).join("")}`);
      }
      await sleep(Math.max(0, INTERFACE.roundEvery - (Date.now() - now.getTime())));
    }
  })();
  const seen = async (): Promise<AlertSeen[]> => alertsOf(await receiver.received(), relayed);
  const waitForAlerts = async (
    what: string,
    wanted: readonly { readonly kind: AlertKind; readonly version?: number }[],
    since: Date,
    timeoutMs: number,
  ): Promise<void> => {
    await waitFor(
      what,
      async () => {
        const alerts = (await seen()).filter((alert) => alert.time >= since);
        const missing = wanted.filter(
          (item) =>
            !alerts.some(
              (alert) =>
                alert.kind === item.kind &&
                (item.version === undefined || alert.database === byVersion(item.version).id),
            ),
        );
        return missing.length === 0 ? true : undefined;
      },
      { timeoutMs, everyMs: 15_000 },
    ).catch(async (error: unknown) => {
      // What did arrive, to tell a missing alert from one sent and lost: kinds and places only, never a body.
      const arrived = (await seen()).filter((alert) => alert.time >= since);
      const missing = wanted.filter(
        (item) =>
          !arrived.some(
            (alert) =>
              alert.kind === item.kind && (item.version === undefined || alert.database === byVersion(item.version).id),
          ),
      );
      trial.log(
        [
          `Alerts received since ${since.toISOString()}: ` +
            (arrived.map((alert) => `${alert.kind} ${placeOf(alert)} (${alert.from})`).join(", ") || "none"),
          `Not received: ${missing
            .map((item) => `${item.kind}${item.version === undefined ? "" : ` ${byVersion(item.version).id}`}`)
            .join(", ")}`,
          ...interfaceView(latest),
        ].join("\n"),
      );
      throw error;
    });
  };

  try {
    // Quiet: writes now and then, no alert from the agent or the interface, heartbeats.
    await phases.run("quiet", async () => {
      const quietStart = new Date();
      while (Date.now() - quietStart.getTime() < QUIET_MS) {
        await trial.write(trial.databases, `${prefix}sql-quiet-${String(Date.now())}`);
        await sleep(60_000);
      }
      const quietEnd = new Date();
      const quietAlerts = (await seen()).filter((alert) => alert.time <= quietEnd);
      const quietHeartbeats = (await receiver.received()).filter(
        (item) => item.channel === "heartbeat" && new Date(item.time) >= quietStart,
      ).length;
      const quietFailing = failingAt.filter((entry) => entry.time >= quietStart && entry.alerts.length > 0);
      report.push(
        `Quiet phase, ${String(QUIET_MS / 60_000)} minutes: ${String(quietAlerts.length)} alerts received since the ` +
          `install, ${String(quietHeartbeats)} heartbeats, ` +
          `${String(failingAt.filter((entry) => entry.time >= quietStart).length)} rounds of the interface, ` +
          `${String(quietFailing.length)} with a failure`,
      );
      expect
        .soft(
          quietAlerts.map((alert) => alert.kind),
          "alerts while all goes well",
        )
        .toEqual([]);
      expect.soft(quietFailing.length, "rounds of the interface with a failure while all goes well").toBe(0);
      // A heartbeat with each state, every ten seconds: half of them at least.
      expect.soft(quietHeartbeats).toBeGreaterThan(QUIET_MS / AGENT.stateEvery / 2);
    });

    // A database stopped, and the agent's account refused replication on another: its capture and its backups fail.
    await phases.run("database-failures", async () => {
      const failures = new Date();
      await trial.stopDatabases([byVersion(STOPPED)]);
      await trial.sql(
        [byVersion(REFUSED)],
        "ALTER ROLE pitrus NOREPLICATION; " +
          "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_replication WHERE usename = 'pitrus'",
        `${prefix}sql-refuse`,
      );
      try {
        await waitForAlerts(
          "the alerts of a database stopped, of a capture and of a full backup refused",
          [
            { kind: "database-unreachable", version: STOPPED },
            { kind: "capture-failing", version: REFUSED },
            { kind: "backup-failing", version: REFUSED },
            { kind: "backup-overdue", version: REFUSED },
          ],
          failures,
          720_000,
        );
      } finally {
        await trial.startDatabases([byVersion(STOPPED)]);
        await trial.sql([byVersion(REFUSED)], "ALTER ROLE pitrus REPLICATION", `${prefix}sql-allow`);
      }
    });

    // With the agent stopped, one database drops the log it held for it, another holds more than a gibibyte.
    await phases.run("log", async () => {
      await trial.stopAgent();
      const held = new Date();
      try {
        await trial.sql([byVersion(RETAINED)], emit(1300), `${prefix}sql-hold`);
        let slot = "";
        for (let tries = 0; tries < 4 && slot !== "lost"; tries++) {
          await trial.sql([byVersion(DROPPED)], emit(200), `${prefix}sql-drop-${String(tries)}`);
          await trial.sql([byVersion(DROPPED)], "CHECKPOINT", `${prefix}sql-checkpoint-${String(tries)}`);
          slot = (await trial.slots([byVersion(DROPPED)], `${prefix}sql-slot-${String(tries)}`)).get(DROPPED) ?? "";
        }
        report.push(`Slot of PostgreSQL ${String(DROPPED)} after the log it dropped: ${slot}`);
      } finally {
        await trial.startAgent();
      }
      await waitForAlerts(
        "the alerts of log dropped and of log held",
        [
          { kind: "log-lost", version: DROPPED },
          { kind: "log-retained", version: RETAINED },
        ],
        held,
        600_000,
      );
      // The log the agent uploads again may fall behind past the short threshold: said, not a failure. The storage
      // phase waits for its own on another database.
      const late = (await seen()).filter((alert) => alert.time >= held && alert.kind === "upload-lag");
      report.push(`Log late after the log phase: ${late.length === 0 ? "none" : String(late.length)}`);
    });

    // The storage cut off the running agent: uploads fail and fall behind, its state stops, so does its heartbeat.
    await phases.run("storage", async () => {
      if (proxy === undefined) throw new Error("No tunnel.");
      await proxy.stop();
      const cut = new Date();
      // The end of the cut: when the tunnel is asked to start again, not when the trial sees it listen, which may come
      // after the agent's first state stored through it.
      let back = new Date();
      try {
        await trial.sql([byVersion(STOPPED), byVersion(RETAINED)], emit(48), `${prefix}sql-segments`);
        // Log late on the database the log phase leaves alone: an alert of that phase on another one, sent once, would
        // otherwise pass for this one.
        await waitForAlerts(
          "the alerts of a storage cut off",
          [{ kind: "upload-failing" }, { kind: "upload-lag", version: STOPPED }, { kind: "agent-silent" }],
          cut,
          600_000,
        );
      } finally {
        back = new Date();
        await proxy.start();
      }
      const heartbeats = (await receiver.received())
        .filter((item) => item.channel === "heartbeat")
        .map((item) => new Date(item.time));
      const before = heartbeats.filter((time) => time < cut).at(-1);
      // A heartbeat on its way when the tunnel stopped may still land: none after the agent's next state.
      const during = heartbeats.filter((time) => time >= new Date(cut.getTime() + 2 * AGENT.stateEvery) && time < back);
      report.push(
        `Heartbeats: last before the cut ${before?.toISOString() ?? "none"}, ${String(during.length)} during the ` +
          `${String(Math.round((back.getTime() - cut.getTime()) / 60_000))} minutes without storage` +
          (during.length === 0
            ? ""
            : ` (cut at ${cut.toISOString()}: ${during.map((time) => time.toISOString()).join(", ")})`),
      );
      expect.soft(during.length, "heartbeats while the agent cannot write its state").toBe(0);
      await waitFor(
        "the heartbeat to come back",
        async () =>
          (await receiver.received()).some((item) => item.channel === "heartbeat" && new Date(item.time) > back)
            ? true
            : undefined,
        { timeoutMs: 300_000, everyMs: 10_000 },
      );
    });

    // A start-up the engine cannot read, written in Dokploy without a redeployment, then put back.
    await phases.run("startup", async () => {
      const changed = byVersion(STOPPED);
      const current = await trial.session.readDatabase({ ref: changed.details.ref });
      if (current?.startup.channel !== "arguments") throw new Error("No start-up arguments.");
      const original = [...current.startup.arguments];
      const startup = new Date();
      await trial.member.post("postgres.update", {
        postgresId: changed.postgresId,
        args: [...original, "-c", "config_file=/etc/postgresql/s20.conf"],
      });
      try {
        await waitForAlerts(
          "the alert of a restore refused",
          [{ kind: "restore-refused", version: STOPPED }],
          startup,
          300_000,
        );
      } finally {
        await trial.member.post("postgres.update", { postgresId: changed.postgresId, args: original });
      }
    });

    // An object deleted from the repository.
    await phases.run("object", async () => {
      const refused = byVersion(REFUSED);
      // A complete segment, which an index lists: an upload of the current segment (`.current-N`) is listed by none,
      // and its deletion raises nothing.
      const segment = async (): Promise<string | undefined> => {
        for await (const key of trial.storage.list(databasePrefix(trial.agent, refused.id))) {
          if (key.includes("/log/") && !/\.current-\d+$/u.test(key)) return key;
        }
        return undefined;
      };
      let deleted = await segment();
      if (deleted === undefined) {
        // Played alone, right after the set-up: a segment completed, then listed by the next part of its index.
        await trial.write([refused], `${prefix}sql-object`);
        await trial.sql([refused], "SELECT pg_switch_wal()", `${prefix}sql-switch`);
        deleted = await waitFor("a complete segment", segment, { timeoutMs: 300_000, everyMs: 10_000 });
        await sleep(90_000);
      }
      const damaged = new Date();
      await trial.storage.delete(deleted);
      await waitForAlerts("the alert of a damaged repository", [{ kind: "repository-damaged" }], damaged, 300_000);
    });

    // Every alert, by kind, and where it came from.
    const all = await seen();
    const kinds = new Map<string, AlertSeen[]>();
    for (const alert of all) kinds.set(alert.kind, [...(kinds.get(alert.kind) ?? []), alert]);
    report.push(
      `Alerts received: ${String(all.length)}`,
      ...[...kinds].map(
        ([kind, alerts]) =>
          `  ${kind}: ${String(alerts.length)}, from the ${alerts[0]?.from ?? ""}, first at ` +
          `${alerts[0]?.time.toISOString() ?? ""}, databases ${[...new Set(alerts.map((alert) => alert.database ?? "-"))].join(" ")}`,
      ),
      `Rounds of the interface: ${String(rounds)}, relays: ${String(relays)}`,
    );
    const expected = [...phases.selected].flatMap((phase) => RAISES[phase]);
    expect
      .soft(
        expected.filter((kind) => !kinds.has(kind)),
        "kinds of failure never alerted",
      )
      .toEqual([]);

    // No known secret in the logs of the agent, of the receiver, of the tunnel, or of the trial.
    const agentLogs = await trial.allAgentLogs();
    const receiverLogs = await receiver.logs();
    const proxyLogs = (await proxy?.logs()) ?? [];
    report.push(
      `Logs searched: agent ${String(agentLogs.length)} lines, receiver ${String(receiverLogs.length)}, ` +
        `tunnel ${String(proxyLogs.length)}`,
    );
    expect.soft(trial.search.leaks("the agent's logs", agentLogs)).toEqual([]);
    expect.soft(trial.search.leaks("the receiver's logs", receiverLogs)).toEqual([]);
    expect.soft(trial.search.leaks("the tunnel's logs", proxyLogs)).toEqual([]);
    expect.soft(trial.search.leaks("what the trial printed", trial.printed)).toEqual([]);
  } catch (error) {
    const lines = await trial.agentLogs().catch(() => []);
    console.log(`The agent's last lines:\n${trial.search.masked(lines.slice(-80)).join("\n")}`);
    throw error;
  } finally {
    rounding.stopped = true;
    await loop;
    console.log(`\n${trial.search.masked([...report, ...phases.summary()]).join("\n")}`);
    try {
      await putAway(scenario);
    } finally {
      await deleteProxy();
    }
  }
  phases.finish();
});

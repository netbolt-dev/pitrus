import { describe, expect, it } from "vitest";

import { AGENT, ChainBuilder, DATABASE, engine, inMinutes, minute, minutes } from "../backup/chains.test-support.js";
import type { AgentState } from "../repository/agent-state.js";
import type { ChainIndex } from "../repository/chain-index.js";
import { agentId, databaseId } from "../repository/layout.js";
import type { RepositoryIssue, RepositoryReport, VerifiedAgent } from "../repository/verification.js";
import { restoreWindow } from "../restore/window.js";
import { SigningKey } from "../trust/signing-keys.js";
import { pruneProgress, type StateSightings, watchRepository, type WatchOptions } from "./watch.js";

// A chain whose full backup ends at minute 2 and whose log proves every change up to the millisecond before minute 10.
// The last instant before a minute, in minutes.
const before = (at: number) => at - 1 / 60_000;

const CHAIN = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 100, 0).build();

function agent(
  options: { id?: string; written?: number; sequence?: number; chains?: readonly ChainIndex[]; state?: false } = {},
): VerifiedAgent {
  const id = options.id === undefined ? AGENT : agentId(options.id);
  const chains = options.chains ?? [CHAIN];
  const state: AgentState = {
    agent: id,
    sequence: options.sequence ?? 3,
    written: minute(options.written ?? 10),
    databases: [
      {
        database: DATABASE,
        chains: chains.map((chain) => ({ chain: chain.chain, parts: chain.parts })),
        lastUpload: minute(10),
        uploadLagSeconds: 30,
        retainedLogBytes: 4096,
      },
    ],
  };
  return {
    agent: id,
    certificate: { agent: id, signingKey: SigningKey.generate().verifyingKey, issued: minute(0) },
    ...(options.state === false ? {} : { state }),
    chains,
  };
}

function report(agents: readonly VerifiedAgent[], issues: readonly RepositoryIssue[] = []): RepositoryReport {
  return { agents, issues, unlisted: [], progress: { states: {}, indexes: {} } };
}

/** The interface saw the state of sequence 3 appear at minute 10. */
const SEEN: StateSightings = { [AGENT]: { sequence: 3, changedAt: minute(10) } };

const options = (at: number, given: Partial<WatchOptions> = {}): WatchOptions => ({
  now: minute(at),
  engine: (name) => (name === engine.name ? engine : undefined),
  sightings: SEEN,
  ...given,
});

describe("watching the repository", () => {
  it("shows each database's window and what the agent reports, and alerts on nothing when all goes well", () => {
    const watch = watchRepository(report([agent()]), options(12));

    expect(watch.alerts).toEqual([]);
    expect(watch.issues).toEqual([]);
    const [shown] = watch.agents;
    expect(shown?.silent).toBe(false);
    expect(shown?.stateWritten).toEqual(minute(10));
    expect(shown?.databases).toEqual([
      {
        database: DATABASE,
        engine: { name: engine.name, version: "1" },
        chains: 1,
        window: restoreWindow([CHAIN], { engine, now: minute(12) }),
        latestFullBackup: minute(2),
        fullBackups: [minute(2)],
        lastUpload: minute(10),
        uploadLagSeconds: 30,
        retainedLogBytes: 4096,
        released: false,
        warnings: [],
      },
    ]);
    expect(shown?.databases[0]?.window?.ranges.map(inMinutes)).toEqual([[2, before(10)]]);
  });

  it("alerts on an agent whose state has not changed for fifteen minutes", () => {
    expect(watchRepository(report([agent()]), options(25)).alerts).toEqual([]);

    const watch = watchRepository(report([agent()]), options(25.1));

    expect(watch.agents[0]?.silent).toBe(true);
    expect(watch.alerts).toEqual([{ kind: "agent-silent", agent: AGENT, time: minute(25.1) }]);
  });

  it("shows what the agent's state reports past the agent's thresholds", () => {
    const behind: VerifiedAgent = {
      ...agent(),
      state: {
        agent: AGENT,
        sequence: 3,
        written: minute(10),
        databases: [{ database: DATABASE, chains: [], uploadLagSeconds: 15 * 60 + 1, retainedLogBytes: 1024 ** 3 + 1 }],
      },
    };
    const watch = watchRepository(report([behind]), options(12));
    expect(watch.agents[0]?.databases[0]?.warnings).toEqual(["upload-lag", "log-retained"]);
    expect(watch.alerts).toEqual([]);
    const atThreshold: VerifiedAgent = {
      ...behind,
      state: {
        agent: AGENT,
        sequence: 3,
        written: minute(10),
        databases: [{ database: DATABASE, chains: [], uploadLagSeconds: 15 * 60, retainedLogBytes: 1024 ** 3 }],
      },
    };
    expect(watchRepository(report([atThreshold]), options(12)).agents[0]?.databases[0]?.warnings).toEqual([]);
    // A threshold of its settings, as the agent's: two minutes.
    const shorter = options(12, { uploadLagWarning: minutes(2) });
    expect(watchRepository(report([atThreshold]), shorter).agents[0]?.databases[0]?.warnings).toEqual(["upload-lag"]);
  });

  it("shows a full backup older than its schedule allows, once the interface knows the schedule", () => {
    // A full backup every hour: due at minute 62, overdue half an hour later, the end of the backup at minute 2.
    const hourly = {
      fullBackupEvery: (shown: string, database: string) =>
        shown === AGENT && database === DATABASE ? minutes(60) : undefined,
    };
    const warnings = (at: number, given: Partial<WatchOptions> = hourly) =>
      watchRepository(report([agent()]), options(at, given)).agents[0]?.databases[0]?.warnings;
    expect(warnings(92)).toEqual([]);
    expect(warnings(92.01)).toEqual(["backup-overdue"]);
    // The screens say since when the next one is awaited: an interval after the end of the latest.
    expect(
      watchRepository(report([agent()]), options(92.01, hourly)).agents[0]?.databases[0]?.fullBackupExpected,
    ).toEqual(minute(62));
    expect(
      watchRepository(report([agent()]), options(92.01)).agents[0]?.databases[0]?.fullBackupExpected,
    ).toBeUndefined();
    // A schedule of a week leaves the margin at a day.
    expect(warnings(2 + 8 * 24 * 60, { fullBackupEvery: () => minutes(7 * 24 * 60) })).toEqual([]);
    expect(warnings(2.01 + 8 * 24 * 60, { fullBackupEvery: () => minutes(7 * 24 * 60) })).toEqual(["backup-overdue"]);
    // A database the agent released takes no more backups: nothing is overdue.
    const released: VerifiedAgent = {
      ...agent(),
      state: {
        agent: AGENT,
        sequence: 3,
        written: minute(10),
        databases: [{ database: DATABASE, chains: [{ chain: CHAIN.chain, parts: CHAIN.parts }], released: true }],
      },
    };
    expect(watchRepository(report([released]), options(92.01, hourly)).agents[0]?.databases[0]?.warnings).toEqual([]);
    // Without the schedule, nothing is compared; the agent alerts on its own.
    expect(warnings(10_000, {})).toEqual([]);
    expect(watchRepository(report([agent()]), options(92.01, hourly)).alerts).not.toContainEqual(
      expect.objectContaining({ kind: "backup-overdue" }),
    );
  });

  it("shows no upload lag while the database waits for its first full backup, as the agent alerts none", () => {
    const first: VerifiedAgent = {
      ...agent(),
      chains: [],
      state: {
        agent: AGENT,
        sequence: 3,
        written: minute(10),
        databases: [{ database: DATABASE, chains: [], uploadLagSeconds: 3 * 3600, retainedLogBytes: 0 }],
      },
    };
    expect(watchRepository(report([first]), options(12)).agents[0]?.databases[0]?.warnings).toEqual([]);
  });

  it("measures the silence by the interface's clock, whatever the agent's clock says", () => {
    // The agent's clock an hour ahead: its state seems written at minute 70, the interface sees it unchanged.
    const ahead = agent({ written: 70 });
    expect(watchRepository(report([ahead]), options(25.1)).agents[0]?.silent).toBe(true);
    // An hour behind, while its sequence moves on: it writes, it is not silent.
    const behind = agent({ written: -50, sequence: 4 });
    const watch = watchRepository(report([behind]), options(40));
    expect(watch.alerts).toEqual([]);
    expect(watch.sightings).toEqual({ [AGENT]: { sequence: 4, changedAt: minute(40) } });
    expect(watch.agents[0]?.lastChange).toEqual(minute(40));
  });

  it("counts an agent it sees for the first time from now, and keeps when its state was seen to change", () => {
    const first = watchRepository(report([agent({ written: -500 })]), options(100, { sightings: {} }));
    expect(first.alerts).toEqual([]);
    expect(first.sightings).toEqual({ [AGENT]: { sequence: 3, changedAt: minute(100) } });

    const unchanged = watchRepository(report([agent()]), options(114, { sightings: first.sightings }));
    expect(unchanged.sightings).toEqual(first.sightings);
    expect(watchRepository(report([agent()]), options(115.1, { sightings: unchanged.sightings })).alerts).toEqual([
      { kind: "agent-silent", agent: AGENT, time: minute(115.1) },
    ]);
  });

  it("keeps no sighting of a retired agent", () => {
    const other = agentId("agent-2");
    const watch = watchRepository(report([agent(), agent({ id: other })]), options(12, { retired: new Set([other]) }));
    expect(Object.keys(watch.sightings)).toEqual([AGENT]);
  });

  it("counts an agent that never wrote its state from its certificate", () => {
    expect(watchRepository(report([agent({ state: false })]), options(14)).alerts).toEqual([]);
    expect(watchRepository(report([agent({ state: false })]), options(16)).alerts).toEqual([
      { kind: "agent-silent", agent: AGENT, time: minute(16) },
    ]);
  });

  it("takes the silence it is told", () => {
    expect(watchRepository(report([agent()]), options(14, { silentAfter: minutes(3) })).agents[0]?.silent).toBe(true);
  });

  it("alerts once per agent on what did not verify, and cuts the window at an object found missing", () => {
    const missing = CHAIN.segments[5]?.object.key ?? "";
    const issues: RepositoryIssue[] = [
      { kind: "missing-object", key: missing, message: "The object its index lists is missing." },
      { kind: "rolled-back", key: `${AGENT}/state`, message: "The agent's state is older than one already seen." },
      { kind: "uncertified-agent", key: "stranger/agent", message: "The agent has no certificate." },
    ];

    const watch = watchRepository(report([agent()], issues), options(12));

    expect(watch.alerts).toEqual([
      { kind: "repository-damaged", agent: AGENT, time: minute(12) },
      { kind: "repository-damaged", time: minute(12) },
    ]);
    expect(watch.issues).toEqual(issues);
    expect(watch.agents[0]?.databases[0]?.window?.ranges.map(inMinutes)).toEqual([[2, before(5)]]);
  });

  it("neither shows nor alerts on an absence the retention explains, but keeps it out of the window", () => {
    const missing = CHAIN.segments[5]?.object.key ?? "";
    const issues: RepositoryIssue[] = [
      { kind: "missing-object", key: missing, message: "The object its index lists is missing." },
    ];

    const watch = watchRepository(report([agent()], issues), { ...options(12), explained: new Set([missing]) });

    expect(watch.alerts).toEqual([]);
    expect(watch.issues).toEqual([]);
    expect(watch.agents[0]?.databases[0]?.window?.ranges.map(inMinutes)).toEqual([[2, before(5)]]);
  });

  it("neither shows nor alerts on a retired agent", () => {
    const retired = agentId("agent-2");
    const issues: RepositoryIssue[] = [
      { kind: "missing-object", key: retired, message: "The documents of an agent already seen are gone." },
    ];

    const watch = watchRepository(
      report([agent(), agent({ id: "agent-2", written: 0 })], issues),
      options(12, { retired: new Set([retired]) }),
    );

    expect(watch.agents.map((shown) => shown.agent)).toEqual([AGENT]);
    expect(watch.issues).toEqual([]);
    expect(watch.alerts).toEqual([]);
  });

  it("lists the full backups of the last 14 days, oldest first, and keeps the latest of all", () => {
    const fortnight = 14 * 24 * 60;
    const later = new ChainBuilder("b").backup(fortnight + 6, fortnight + 9, fortnight + 6, fortnight + 8).build();
    const watch = watchRepository(
      report([agent({ chains: [later, CHAIN], written: fortnight + 10 })]),
      options(fortnight + 10, { sightings: { [AGENT]: { sequence: 3, changedAt: minute(fortnight + 10) } } }),
    );

    expect(watch.agents[0]?.databases[0]?.fullBackups).toEqual([minute(fortnight + 8)]);
    expect(watch.agents[0]?.databases[0]?.latestFullBackup).toEqual(minute(fortnight + 8));
    expect(watchRepository(report([agent()]), options(12)).agents[0]?.databases[0]?.fullBackups).toEqual([minute(2)]);
  });

  it("shows a database of an engine the interface lacks without its window", () => {
    const watch = watchRepository(report([agent()]), options(12, { engine: () => undefined }));

    expect(watch.agents[0]?.databases[0]?.window).toBeUndefined();
    expect(watch.agents[0]?.databases[0]?.latestFullBackup).toEqual(minute(2));
  });

  it("shows a database the state reports before any chain, and one released", () => {
    const fresh = agent({ chains: [] });
    const released: VerifiedAgent = {
      ...agent(),
      state: {
        agent: AGENT,
        sequence: 4,
        written: minute(10),
        databases: [{ database: databaseId("billing"), chains: [], released: true }],
      },
    };

    expect(watchRepository(report([fresh]), options(12)).agents[0]?.databases).toEqual([
      {
        database: DATABASE,
        chains: 0,
        fullBackups: [],
        lastUpload: minute(10),
        uploadLagSeconds: 30,
        retainedLogBytes: 4096,
        released: false,
        warnings: [],
      },
    ]);
    expect(
      watchRepository(report([released]), options(12)).agents[0]?.databases.map((shown) => [
        shown.database,
        shown.released,
      ]),
    ).toEqual([
      ["billing", true],
      ["orders", false],
    ]);
  });
});

describe("what a verification saw", () => {
  it("is kept without the agents retired", () => {
    const progress = {
      states: { "agent-1": 4, "agent-2": 9 },
      indexes: { "agent-1/orders/a": 3, "agent-2/users/u1": 2, "agent-20/users/u1": 1 },
    };

    expect(pruneProgress(progress, new Set(["agent-2"]))).toEqual({
      states: { "agent-1": 4 },
      indexes: { "agent-1/orders/a": 3, "agent-20/users/u1": 1 },
    });
  });

  it("is kept without the chains the retention deleted", () => {
    const progress = { states: { "agent-1": 4 }, indexes: { "agent-1/orders/a": 3, "agent-1/orders/b": 2 } };

    expect(pruneProgress(progress, new Set(), new Set(["agent-1/orders/a"]))).toEqual({
      states: { "agent-1": 4 },
      indexes: { "agent-1/orders/b": 2 },
    });
  });
});

import { describe, expect, it } from "vitest";

import { AGENT, ChainBuilder, DATABASE, engine, minute } from "../backup/chains.test-support.js";
import type { AgentState } from "../repository/agent-state.js";
import { agentId, databaseId } from "../repository/layout.js";
import type { RepositoryReport, VerifiedAgent } from "../repository/verification.js";
import { SigningKey } from "../trust/signing-keys.js";
import { alertKey } from "./alerts.js";
import { type Readiness, monitoringRound, type MonitoringRoundInput } from "./round.js";

const CHAIN = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 100, 0).build();

function agent(id = AGENT, written = 10): VerifiedAgent {
  const state: AgentState = {
    agent: id,
    sequence: 3,
    written: minute(written),
    databases: [{ database: DATABASE, chains: [{ chain: CHAIN.chain, parts: CHAIN.parts }] }],
  };
  return {
    agent: id,
    certificate: { agent: id, signingKey: SigningKey.generate().verifyingKey, issued: minute(0) },
    state,
    chains: [CHAIN],
  };
}

function report(agents: readonly VerifiedAgent[]): RepositoryReport {
  return {
    agents,
    issues: [],
    unlisted: [],
    progress: {
      states: Object.fromEntries(agents.map((item) => [item.agent, 3])),
      indexes: {},
    },
  };
}

const input = (at: number, given: Partial<MonitoringRoundInput> = {}): MonitoringRoundInput => ({
  report: report([agent()]),
  now: minute(at),
  engine: (name) => (name === engine.name ? engine : undefined),
  // The interface saw the state of sequence 3 appear at minute 10.
  sightings: { [AGENT]: { sequence: 3, changedAt: minute(10) } },
  ...given,
});

const refused: Readiness = {
  agent: AGENT,
  database: DATABASE,
  databaseName: "Orders",
  refusal: "unreadable-startup",
  checkedAt: minute(5),
};

describe("a round of the monitoring", () => {
  it("finds nothing failing and sends nothing when all goes well", () => {
    const round = monitoringRound(input(12));

    expect(round.failing).toEqual([]);
    expect(round.due).toEqual([]);
    expect(round.sent).toEqual({});
    expect(round.watch.agents[0]?.databases[0]?.window?.ranges).toHaveLength(1);
  });

  it("warns of log late past the threshold it is given", () => {
    const late = agent();
    if (late.state === undefined) throw new Error("No state.");
    const state: AgentState = {
      ...late.state,
      databases: late.state.databases.map((item) => ({ ...item, uploadLagSeconds: 3 * 60 })),
    };
    const lagging: VerifiedAgent = { ...late, state };
    const warnings = (given: Partial<MonitoringRoundInput>) =>
      monitoringRound(input(12, { report: report([lagging]), ...given })).watch.agents[0]?.databases[0]?.warnings;

    expect(warnings({})).toEqual([]);
    expect(warnings({ uploadLagWarning: 2 * 60_000 })).toEqual(["upload-lag"]);
  });

  it("sends a failure once, then again after six hours while it lasts", () => {
    const first = monitoringRound(input(30));
    expect(first.due.map((alert) => alert.kind)).toEqual(["agent-silent"]);

    const second = monitoringRound(input(31, { sent: first.sent }));
    expect(second.failing.map((alert) => alert.kind)).toEqual(["agent-silent"]);
    expect(second.due).toEqual([]);

    const later = monitoringRound(input(30 + 6 * 60, { sent: second.sent }));
    expect(later.due.map((alert) => alert.kind)).toEqual(["agent-silent"]);
  });

  it("alerts on a database whose restore the last check of the platform found refused", () => {
    const round = monitoringRound(input(12, { readiness: [refused] }));

    expect(round.due).toEqual([
      { kind: "restore-refused", agent: AGENT, database: DATABASE, databaseName: "Orders", time: minute(12) },
    ]);
    expect(Object.keys(round.sent)).toEqual([alertKey({ kind: "restore-refused", agent: AGENT, database: DATABASE })]);
  });

  it("forgets the check of a database the agent no longer protects, or released", () => {
    const gone = { ...refused, database: databaseId("gone-db") };
    const removed = monitoringRound(input(12, { readiness: [refused, gone] }));
    expect(removed.failing.map((alert) => alert.database)).toEqual([DATABASE]);
    expect(removed.readiness).toEqual([refused]);

    const released = agent();
    const state = released.state;
    if (state === undefined) throw new Error("The agent has a state.");
    const releasedState = {
      ...state,
      databases: state.databases.map((entry) => ({ ...entry, released: true as const })),
    };
    const round = monitoringRound(
      input(12, { report: report([{ ...released, state: releasedState }]), readiness: [refused] }),
    );
    expect(round.failing).toEqual([]);
    expect(round.readiness).toEqual([]);
  });

  it("keeps the checks of an agent that has not written its state yet", () => {
    const { state: _state, ...silentYet } = agent();
    const round = monitoringRound(input(12, { report: report([silentYet]), readiness: [refused] }));

    expect(round.readiness).toEqual([refused]);
  });

  it("forgets a retired agent: neither shown, nor alerted on, nor kept in the progress", () => {
    const other = agentId("agent-2");
    const round = monitoringRound(
      input(30, {
        report: report([agent(), agent(other)]),
        retired: new Set([other]),
        readiness: [{ ...refused, agent: other }],
      }),
    );

    expect(round.watch.agents.map((item) => item.agent)).toEqual([AGENT]);
    expect(round.failing.map((alert) => `${alert.kind} ${alert.agent ?? ""}`)).toEqual([`agent-silent ${AGENT}`]);
    expect(Object.keys(round.progress.states)).toEqual([AGENT]);
    expect(Object.keys(round.sightings)).toEqual([AGENT]);
  });
});

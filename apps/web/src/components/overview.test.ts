import { describe, expect, it } from "vitest";

import type { AgentSummary, DatabaseSummary, Monitoring, WatchedDatabase } from "../api.js";
import { failuresOf, figuresOf, stateOf, watchedDatabases } from "./overview.js";

const NOW = "2026-12-21T17:40:00.000Z";
const database = (id: string, overrides: Partial<WatchedDatabase> = {}): WatchedDatabase => ({
  database: id,
  databaseName: null,
  chains: 1,
  window: [{ start: "2026-12-14T03:02:00.000Z", end: NOW }],
  latestFullBackup: "2026-12-21T03:00:00.000Z",
  lastUpload: NOW,
  uploadLagSeconds: 3,
  retainedLogBytes: 1024,
  released: false,
  warnings: [],
  restore: null,
  ...overrides,
});
const monitoring: Monitoring = {
  status: "checked",
  missing: [],
  checkedAt: NOW,
  attemptedAt: NOW,
  alertChannelSet: false,
  agents: [
    {
      agent: "agent-a",
      stateWritten: NOW,
      lastChange: NOW,
      silent: false,
      databases: [
        database("db-shop"),
        database("db-billing", {
          latestFullBackup: "2026-12-14T03:00:00.000Z",
          fullBackupExpected: "2026-12-21T03:00:00.000Z",
          warnings: ["backup-overdue"],
        }),
      ],
    },
    {
      agent: "agent-b",
      stateWritten: "2026-12-21T15:02:00.000Z",
      lastChange: "2026-12-21T15:02:00.000Z",
      silent: true,
      databases: [
        database("db-analytics", { window: [{ start: "2026-12-15T02:00:00.000Z", end: "2026-12-21T15:02:00.000Z" }] }),
      ],
    },
  ],
  issues: [
    { kind: "refused", key: "a" },
    { kind: "missing", key: "b" },
  ],
  alerts: [
    { kind: "agent-silent", agent: "agent-b", database: null, since: "2026-12-21T15:02:00.000Z" },
    { kind: "repository-damaged", agent: null, database: null, since: "2026-12-21T17:36:00.000Z" },
  ],
};
const summary = (id: string, name: string): DatabaseSummary => ({
  id,
  name,
  engine: "engine",
  engineName: "Engine",
  version: "17",
  agentId: "agent-a",
  serverName: "prod-1",
  state: "protected",
  createdAt: "2026-12-14T03:00:00.000Z",
  procedureId: null,
});
const agents = [{ id: "agent-b", serverName: "data-2" }] as AgentSummary[];
const FORMATS = {
  clock: (time: Date) => time.toISOString().slice(11, 16),
  date: (time: Date) => time.toISOString().slice(0, 10),
  dateTime: (time: Date) => time.toISOString().slice(0, 16),
  server: (name: string) => name,
};

describe("the overview of a round", () => {
  const watched = watchedDatabases(monitoring, [summary("db-shop", "shop"), summary("db-billing", "billing")]);

  it("names each database as the registry does, or by its identifier", () => {
    expect(watched.map((entry) => entry.name)).toEqual(["shop", "billing", "db-analytics"]);
  });

  it("lists the failures found, and each full backup older than its schedule", () => {
    const failures = failuresOf(monitoring, watched, agents, FORMATS);
    expect(failures.map((failure) => [failure.title, failure.since])).toEqual([
      [{ key: "monitoring.failure.silent", values: { server: "data-2" } }, "2026-12-21T15:02:00.000Z"],
      [{ key: "monitoring.failure.damaged", values: { count: 2 } }, "2026-12-21T17:36:00.000Z"],
      [{ key: "monitoring.failure.overdue", values: { name: "billing" } }, "2026-12-21T03:00:00.000Z"],
    ]);
    expect(failures[2]?.text).toEqual({
      key: "monitoring.failure.overdueExpected",
      values: { date: "2026-12-14", expected: "2026-12-21T03:00" },
    });
  });

  it("counts the databases, those a restore reaches to the minute, the failures and the oldest minute", () => {
    const figures = figuresOf(watched, failuresOf(monitoring, watched, agents, FORMATS));
    expect(figures).toEqual({
      databases: 3,
      servers: 2,
      restorable: 2,
      stops: { name: "db-analytics", at: "2026-12-21T15:02:00.000Z" },
      failures: 3,
      failingSince: "2026-12-21T03:00:00.000Z",
      oldest: { name: "shop", at: "2026-12-14T03:02:00.000Z" },
    });
  });

  it("says the state of a database in a word, the most urgent first", () => {
    expect(watched.map((entry) => stateOf(entry).key)).toEqual([
      "monitoring.state.restorable",
      "monitoring.state.overdue",
      "monitoring.state.silent",
    ]);
  });
});

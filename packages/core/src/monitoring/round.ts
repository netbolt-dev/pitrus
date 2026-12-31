// A round of the interface's monitoring (docs/adr/0023-monitoring.md), without side effects: from what the
// verification of the repository read, what the last checks of the platform found, and the alerts sent before, it
// gives what to show, what is failing, which alerts are due, and what to keep for the next round. Reading the
// repository, reading the platform, the clock and the sending go through ports, in the shell.
import type { Engine } from "../seams/engine.js";
import type { DatabaseDetails } from "../seams/platform.js";
import type { AgentId, DatabaseId } from "../repository/layout.js";
import type { RepositoryProgress, RepositoryReport } from "../repository/verification.js";
import { type Alert, alertsDue } from "./alerts.js";
import { type RestoreRefusal, restoreRefusal } from "./readiness.js";
import {
  pruneProgress,
  type RepositoryWatch,
  type StateSightings,
  watchRepository,
  type WatchOptions,
} from "./watch.js";

/** What the last check of a protected database on the platform found. */
export interface Readiness {
  readonly agent: AgentId;
  readonly database: DatabaseId;
  readonly databaseName?: string;
  /** Why a restore would refuse; absent when it would not. */
  readonly refusal?: RestoreRefusal;
  readonly checkedAt: Date;
}

/** Checks a protected database as the platform describes it now: whether its restore would refuse, and why. */
export function checkReadiness(
  engine: Engine,
  protectedDatabase: { readonly agent: AgentId; readonly database: DatabaseId },
  details: DatabaseDetails,
  now: Date,
): Readiness {
  const refusal = restoreRefusal(engine, details);
  return {
    agent: protectedDatabase.agent,
    database: protectedDatabase.database,
    databaseName: details.name,
    ...(refusal === undefined ? {} : { refusal }),
    checkedAt: now,
  };
}

/** What a round is given. */
export interface MonitoringRoundInput {
  /** The verification of the repository this round. */
  readonly report: RepositoryReport;
  readonly now: Date;
  /** The engine of a name, to compute the restore windows. */
  readonly engine: (name: string) => Engine | undefined;
  /** The agents the interface retired: no longer shown, nor alerted on. */
  readonly retired?: ReadonlySet<string>;
  /** The keys of the issues the retention explains: unusable, but neither shown nor alerted on (`WatchOptions`). */
  readonly explained?: ReadonlySet<string>;
  /** The chains the retention deleted, `<agent>/<database>/<chain>`: what the round keeps for the next one forgets them. */
  readonly deleted?: ReadonlySet<string>;
  /** How often each database takes a full backup, when the interface knows it (`WatchOptions`). */
  readonly fullBackupEvery?: WatchOptions["fullBackupEvery"];
  /** The last check of each protected database on the platform. */
  readonly readiness?: readonly Readiness[];
  /** The databases whose backups the storage has not kept as set for too long (docs/adr/0063). */
  readonly mismatched?: readonly { readonly agent: AgentId; readonly database: DatabaseId }[];
  /** When each alert was last sent, by `alertKey`, as the previous round left it. */
  readonly sent?: Readonly<Record<string, string>>;
  /** How long an agent's state may stay unchanged before the agent is silent. */
  readonly silentAfter?: number;
  /** Past this lag of a database's uploads, in milliseconds, the interface warns. */
  readonly uploadLagWarning?: number;
  /**
   * When the interface last saw each agent's state change, as the previous round left it (`sightings` of the round):
   * `{}` at the first round only. Without them, no agent is ever silent.
   */
  readonly sightings: StateSightings;
}

/** What a round gives. */
export interface MonitoringRound {
  readonly watch: RepositoryWatch;
  /** Every failure found this round. */
  readonly failing: readonly Alert[];
  /** The alerts to send now: each failure once, then again after `ALERT_REPEAT`. */
  readonly due: readonly Alert[];
  /** When each alert was sent, to keep for the next round, as if every alert due went out. */
  readonly sent: Readonly<Record<string, string>>;
  /** The verification's progress to keep for the next round, without the retired agents. */
  readonly progress: RepositoryProgress;
  /** When the interface saw each agent's state change, to keep for the next round. */
  readonly sightings: StateSightings;
  /**
   * The checks of the platform to keep: those of the databases the agents' states still report as protected, not
   * released. A database whose protection was removed no longer alerts. An agent that has not written a state yet
   * keeps its checks, as one the round did not read.
   */
  readonly readiness: readonly Readiness[];
}

/** A round of the monitoring: what to show, what fails, and what to send. */
export function monitoringRound(input: MonitoringRoundInput): MonitoringRound {
  const retired = input.retired ?? new Set<string>();
  const watch = watchRepository(input.report, {
    now: input.now,
    engine: input.engine,
    retired,
    ...(input.explained === undefined ? {} : { explained: input.explained }),
    ...(input.fullBackupEvery === undefined ? {} : { fullBackupEvery: input.fullBackupEvery }),
    ...(input.silentAfter === undefined ? {} : { silentAfter: input.silentAfter }),
    ...(input.uploadLagWarning === undefined ? {} : { uploadLagWarning: input.uploadLagWarning }),
    sightings: input.sightings,
  });
  const states = new Map(input.report.agents.map((agent) => [agent.agent as string, agent.state]));
  const readiness = (input.readiness ?? []).filter((entry) => {
    if (retired.has(entry.agent)) return false;
    const state = states.get(entry.agent);
    if (state === undefined) return true;
    return state.databases.some((reported) => reported.database === entry.database && reported.released !== true);
  });
  const refusals: Alert[] = readiness
    .filter((entry) => entry.refusal !== undefined)
    .map((entry) => ({
      kind: "restore-refused",
      agent: entry.agent,
      database: entry.database,
      ...(entry.databaseName === undefined ? {} : { databaseName: entry.databaseName }),
      time: input.now,
    }));
  const mismatches: Alert[] = (input.mismatched ?? []).map(({ agent, database }) => ({
    kind: "retention-mismatch",
    agent,
    database,
    time: input.now,
  }));
  const failing = [...watch.alerts, ...refusals, ...mismatches];
  const { due, sent } = alertsDue(failing, input.sent ?? {}, input.now);
  return {
    watch,
    failing,
    due,
    sent,
    progress: pruneProgress(input.report.progress, retired, input.deleted),
    sightings: watch.sightings,
    readiness,
  };
}

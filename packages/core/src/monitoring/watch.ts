// What the interface reads of the agents in the repository (architecture, sections 3.6 and 4.2; docs/adr/0023-
// monitoring.md): computed without side effects from a verification of the repository and the current time, which
// the caller gives. For each agent, whether it still writes its state; for each of its databases, the restore window
// and what the agent reports of it. The failures found become alerts: an agent silent for too long, a repository that
// did not verify. What the verification saw is kept between two of them, without the agents the interface retired.

import type { ChainIndex } from "../repository/chain-index.js";
import type { RepositoryIssueKind } from "../repository/errors.js";
import type { AgentId, DatabaseId } from "../repository/layout.js";
import type {
  RepositoryIssue,
  RepositoryProgress,
  RepositoryReport,
  VerifiedAgent,
} from "../repository/verification.js";
import { backupOverdueAfter } from "../backup/schedule.js";
import { restoreWindow, type RestoreWindow } from "../restore/window.js";
import type { Engine } from "../seams/engine.js";
import type { Alert } from "./alerts.js";

/** How long an agent's state may stay unchanged: it writes one every minute. */
export const SILENT_AFTER = 15 * 60_000;

/** How far behind its uploads a database may fall before the agent alerts (`upload-lag`), in seconds. */
export const UPLOAD_LAG_WARNING_SECONDS = 15 * 60;

/** How far back the full backups of a database are listed for the screens: the days a bar of days shows. */
export const FULL_BACKUPS_SHOWN = 14 * 86_400_000;

/** How much log a database may hold for its agent before the agent alerts (`log-retained`). */
export const RETAINED_LOG_WARNING_BYTES = 1024 ** 3;

/**
 * What the agent's state shows past the agent's own thresholds: the interface cannot see the failures an agent alerts
 * on, which its state does not carry, but it can see these.
 */
export type DatabaseWarning = "upload-lag" | "log-retained" | "backup-overdue";

/** What watching the repository takes. */
export interface WatchOptions {
  /** The current time; the core never reads the clock. */
  readonly now: Date;
  /** The engine of a chain, by the neutral name its index records; undefined for an engine the interface lacks. */
  readonly engine: (name: string) => Engine | undefined;
  /** How long an agent's state may stay unchanged before the agent counts as silent. */
  readonly silentAfter?: number;
  /** Past this lag of a database's uploads, in milliseconds, the interface warns: 15 minutes by default, as the agent. */
  readonly uploadLagWarning?: number;
  /** Agents the interface retired: neither shown nor alerted on. */
  readonly retired?: ReadonlySet<string>;
  /**
   * The keys of the issues the retention explains (`explainAbsences`): objects it deleted or let the bucket expire,
   * and chains it deleted. They stay unusable for the window, but are neither shown as issues nor alerted on.
   */
  readonly explained?: ReadonlySet<string>;
  /**
   * How often each database takes a full backup, as the interface wrote it in its agent's settings; undefined for a
   * database whose schedule it does not know, whose full backups are then not compared with it.
   */
  readonly fullBackupEvery?: (agent: AgentId, database: DatabaseId) => number | undefined;
  /**
   * The sequence of each agent's state when the interface last saw it change, as the previous watch left it: required,
   * since a shell that does not carry them from one watch to the next sees every agent for the first time, and never
   * silent. An agent the interface sees for the first time, as after it starts without them, counts from `now`.
   */
  readonly sightings: StateSightings;
}

/**
 * The sequence of an agent's state, and when the interface saw it change, by the interface's clock: the silence of an
 * agent is measured from it, never from the time the agent writes in its state, which comes from its own clock.
 */
export interface StateSighting {
  readonly sequence: number;
  readonly changedAt: Date;
}

export type StateSightings = Readonly<Record<string, StateSighting>>;

/** What the screens show of a protected database. */
export interface DatabaseWatch {
  readonly database: DatabaseId;
  /** The name the newest chain records, when the agent knew it. */
  readonly databaseName?: string;
  /** The engine and version of its newest chain. */
  readonly engine?: { readonly name: string; readonly version: string };
  /** How many chains the repository holds of it. */
  readonly chains: number;
  /** The instants it can be restored to; undefined when its engine is one the interface lacks. */
  readonly window?: RestoreWindow;
  /** The end of its latest full backup that an index lists. */
  readonly latestFullBackup?: Date;
  /** The ends of the full backups the indexes list from the last `FULL_BACKUPS_SHOWN`, oldest first. */
  readonly fullBackups: readonly Date[];
  /**
   * When the next full backup is expected, by the schedule the interface knows: the end of the latest one, plus its
   * interval. Absent without a full backup yet, without a known schedule, or once the database is released.
   */
  readonly fullBackupExpected?: Date;
  /** What the agent's state reports of it. */
  readonly lastUpload?: Date;
  readonly uploadLagSeconds?: number;
  readonly retainedLogBytes?: number;
  /** Abandoned, and released by the agent: nothing more comes. */
  readonly released: boolean;
  /** What the state shows past the agent's thresholds; the agent alerts on these itself. */
  readonly warnings: readonly DatabaseWarning[];
}

/** What the screens show of an agent. */
export interface AgentWatch {
  readonly agent: AgentId;
  /** When it last wrote its state, by its own clock; undefined if it never did. */
  readonly stateWritten?: Date;
  /** When the interface last saw its state change, or since when it waits for a first state, by its own clock. */
  readonly lastChange: Date;
  /** Whether its state stayed unchanged for too long. */
  readonly silent: boolean;
  readonly databases: readonly DatabaseWatch[];
}

/** What the interface reads of the repository at one time. */
export interface RepositoryWatch {
  readonly agents: readonly AgentWatch[];
  /** What the verification found refused, missing or rolled back, but for retired agents. */
  readonly issues: readonly RepositoryIssue[];
  /** The failures found, as alerts dated `now`. */
  readonly alerts: readonly Alert[];
  /** The sightings to keep for the next watch, without the retired agents. */
  readonly sightings: StateSightings;
}

/** The issues that make an object unusable, so that the window never offers an instant that needs it. */
const UNUSABLE: ReadonlySet<RepositoryIssueKind> = new Set([
  "missing-object",
  "size-mismatch",
  "digest-mismatch",
  "chain-key-mismatch",
  "unknown-chain-key",
]);

/**
 * The keys of the objects a verification found unusable although an index lists them, so that a window or a restore
 * never needs one (`ChainReadingOptions.unusable`).
 */
export function unusableObjects(issues: readonly RepositoryIssue[]): ReadonlySet<string> {
  return new Set(issues.filter((issue) => UNUSABLE.has(issue.kind)).map((issue) => issue.key));
}

/** The agent whose folder holds a key, if the key is in one. */
function agentOf(key: string): string | undefined {
  const folder = key.split("/", 1)[0];
  return folder === undefined || folder === "" ? undefined : folder;
}

/**
 * Whether the latest full backup of a database is older than its schedule allows, as the agent alerts: its interval,
 * then `backupOverdueAfter` of it. Measured from the backup's end, as the agent counts, so the screen never warns
 * before the agent alerts. A database without a full backup yet, or released, is not.
 */
function fullBackupOverdue(
  agent: VerifiedAgent,
  database: DatabaseId,
  latestFullBackup: Date | undefined,
  released: boolean,
  options: WatchOptions,
): boolean {
  if (latestFullBackup === undefined || released) return false;
  const every = options.fullBackupEvery?.(agent.agent, database);
  if (every === undefined) return false;
  return options.now.getTime() - latestFullBackup.getTime() > every + backupOverdueAfter(every);
}

function databaseWatch(
  agent: VerifiedAgent,
  database: DatabaseId,
  chains: readonly ChainIndex[],
  unusable: ReadonlySet<string>,
  options: WatchOptions,
): DatabaseWatch {
  const reported = agent.state?.databases.find((entry) => entry.database === database);
  const newest = chains.reduce<ChainIndex | undefined>(
    (latest, chain) => (latest === undefined || chain.written > latest.written ? chain : latest),
    undefined,
  );
  const fullBackupTaken = newest?.backups.some((backup) => backup.kind === "full") === true;
  const engine = newest === undefined ? undefined : options.engine(newest.engine.name);
  let window: RestoreWindow | undefined;
  if (engine !== undefined) {
    window = restoreWindow(chains, { engine, now: options.now, unusable });
  }
  let latestFullBackup: Date | undefined;
  const fullBackups: Date[] = [];
  const shownFrom = options.now.getTime() - FULL_BACKUPS_SHOWN;
  for (const chain of chains) {
    for (const backup of chain.backups) {
      if (backup.kind !== "full") continue;
      if (latestFullBackup === undefined || backup.times.end > latestFullBackup) latestFullBackup = backup.times.end;
      if (backup.times.end.getTime() >= shownFrom) fullBackups.push(backup.times.end);
    }
  }
  fullBackups.sort((a, b) => a.getTime() - b.getTime());
  const every = options.fullBackupEvery?.(agent.agent, database);
  const fullBackupExpected =
    latestFullBackup === undefined || every === undefined || reported?.released === true
      ? undefined
      : new Date(latestFullBackup.getTime() + every);
  return {
    database,
    ...(newest?.databaseName === undefined ? {} : { databaseName: newest.databaseName }),
    ...(newest === undefined ? {} : { engine: { name: newest.engine.name, version: newest.engine.version } }),
    chains: chains.length,
    ...(window === undefined ? {} : { window }),
    ...(latestFullBackup === undefined ? {} : { latestFullBackup }),
    fullBackups,
    ...(fullBackupExpected === undefined ? {} : { fullBackupExpected }),
    ...(reported?.lastUpload === undefined ? {} : { lastUpload: reported.lastUpload }),
    ...(reported?.uploadLagSeconds === undefined ? {} : { uploadLagSeconds: reported.uploadLagSeconds }),
    ...(reported?.retainedLogBytes === undefined ? {} : { retainedLogBytes: reported.retainedLogBytes }),
    released: reported?.released === true,
    warnings: [
      // As the agent, no upload lag while its newest lineage waits for its first full backup.
      ...((reported?.uploadLagSeconds ?? 0) * 1000 > (options.uploadLagWarning ?? UPLOAD_LAG_WARNING_SECONDS * 1000) &&
      fullBackupTaken
        ? (["upload-lag"] as const)
        : []),
      ...((reported?.retainedLogBytes ?? 0) > RETAINED_LOG_WARNING_BYTES ? (["log-retained"] as const) : []),
      ...(fullBackupOverdue(agent, database, latestFullBackup, reported?.released === true, options)
        ? (["backup-overdue"] as const)
        : []),
    ],
  };
}

/**
 * What the interface shows and alerts on, from a verification of the repository.
 *
 * - An agent is silent once the interface has seen its state unchanged for longer than `silentAfter`, by its own
 *   clock: the agent writes its state every minute, with a new sequence, and once more when it stops. Before its first
 *   state, it counts from its certificate, which the interface issued.
 * - A database's window is computed from its chains, without the objects the verification found missing or different.
 * - Each agent with issues alerts once as `repository-damaged`; issues outside the folder of a certified agent alert
 *   without an agent.
 */
export function watchRepository(report: RepositoryReport, options: WatchOptions): RepositoryWatch {
  const silentAfter = options.silentAfter ?? SILENT_AFTER;
  const retired = options.retired ?? new Set<string>();
  const now = options.now.getTime();
  const issues = report.issues.filter((issue) => {
    const agent = agentOf(issue.key);
    return agent === undefined || !retired.has(agent);
  });
  const unusable = unusableObjects(issues);
  const explained = options.explained ?? new Set<string>();
  const damage = issues.filter((issue) => !explained.has(issue.key));
  const alerts: Alert[] = [];
  const sightings: Record<string, StateSighting> = {};

  const agents: AgentWatch[] = [];
  for (const agent of report.agents) {
    if (retired.has(agent.agent)) continue;
    const written = agent.state?.written;
    const sequence = agent.state?.sequence;
    const seen = options.sightings[agent.agent];
    let lastChange: Date;
    if (sequence === undefined) {
      lastChange = agent.certificate.issued;
    } else {
      lastChange = seen?.sequence === sequence ? seen.changedAt : options.now;
      sightings[agent.agent] = { sequence, changedAt: lastChange };
    }
    const silent = now - lastChange.getTime() > silentAfter;
    if (silent) alerts.push({ kind: "agent-silent", agent: agent.agent, time: options.now });

    const byDatabase = new Map<DatabaseId, ChainIndex[]>();
    for (const database of agent.state?.databases ?? []) byDatabase.set(database.database, []);
    for (const chain of agent.chains) {
      const chains = byDatabase.get(chain.database) ?? [];
      chains.push(chain);
      byDatabase.set(chain.database, chains);
    }
    const databases = [...byDatabase]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([database, chains]) => databaseWatch(agent, database, chains, unusable, options));
    agents.push({
      agent: agent.agent,
      ...(written === undefined ? {} : { stateWritten: written }),
      lastChange,
      silent,
      databases,
    });
  }

  const damaged = new Set<string>();
  let outside = false;
  const known = new Set(report.agents.map((agent) => agent.agent as string));
  for (const issue of damage) {
    const agent = agentOf(issue.key);
    if (agent !== undefined && known.has(agent)) damaged.add(agent);
    else outside = true;
  }
  for (const agent of [...damaged].sort()) {
    alerts.push({ kind: "repository-damaged", agent: agent as AgentId, time: options.now });
  }
  if (outside) alerts.push({ kind: "repository-damaged", time: options.now });

  return { agents, issues: damage, alerts, sightings };
}

/**
 * What a verification saw, without the agents the interface retired and the chains the retention deleted (paths
 * `<agent>/<database>/<chain>`): kept for the next verification, which would otherwise report as gone the documents
 * of an agent removed on purpose, or the index of a chain deleted on purpose.
 */
export function pruneProgress(
  progress: RepositoryProgress,
  retired: ReadonlySet<string>,
  deleted: ReadonlySet<string> = new Set(),
): RepositoryProgress {
  const keep = (path: string) => !retired.has(path.split("/", 1)[0] ?? "") && !deleted.has(path);
  return {
    states: Object.fromEntries(Object.entries(progress.states).filter(([agent]) => keep(agent))),
    indexes: Object.fromEntries(Object.entries(progress.indexes).filter(([path]) => keep(path))),
  };
}

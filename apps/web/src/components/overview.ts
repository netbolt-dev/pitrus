// What the overview says of the monitoring's last round (docs/adr/0023): the state of each protected database, the
// failures found, and the four figures at the top. Pure, as days.ts: the screens translate the keys.
import type { AgentSummary, DatabaseSummary, Monitoring, WatchedAgent, WatchedDatabase } from "../api.js";
import type { MessageKey } from "../i18n/messages.js";
import type { Tone } from "../kit/index.js";
import { tellApart } from "../place.js";
import type { Said } from "./days.js";

/** A database of the round, with its agent and what the registry knows of it. */
export interface Watched {
  readonly agent: WatchedAgent;
  readonly database: WatchedDatabase;
  readonly summary: DatabaseSummary | undefined;
  readonly name: string;
  /** Where it is on the platform, once Pitrus read it, or its host name when another has the same name. */
  readonly place: string | undefined;
  /** Its name in a sentence: with its place when another database has the same name (docs/adr/0055). */
  readonly label: string;
}

/** The databases of the round, in the order of the registry, as in the list of the databases; the others come last. */
export function watchedDatabases(monitoring: Monitoring, databases: readonly DatabaseSummary[]): Watched[] {
  const byId = new Map(databases.map((database) => [database.id, database]));
  const ranks = new Map(databases.map((database, rank) => [database.id, rank]));
  const rankOf = ({ database }: Watched) => ranks.get(database.database) ?? databases.length;
  const apart = tellApart(databases);
  const watched = monitoring.agents.flatMap((agent) =>
    agent.databases.map((database) => {
      const summary = byId.get(database.database);
      const told = apart.get(database.database);
      const name = summary?.name ?? database.databaseName ?? database.database;
      const label = told?.label ?? name;
      const place = label !== name || (summary?.place.length ?? 0) > 0 ? told?.place : undefined;
      return { agent, database, summary, name, place, label };
    }),
  );
  return watched.sort((a, b) => rankOf(a) - rankOf(b));
}

/** The server of an agent, as the registry names it; undefined for an agent it does not know. */
export function serverOf(agent: string, agents: readonly AgentSummary[]): string | undefined {
  return agents.find((known) => known.id === agent)?.serverName;
}

/** Whether a restore reaches the latest minutes: a window, an agent that writes, a database still followed. */
export function restorableNow(watched: Watched): boolean {
  const window = watched.database.window;
  return (
    window !== null &&
    window.length > 0 &&
    !watched.agent.silent &&
    !watched.database.released &&
    watched.database.restore?.refusal == null
  );
}

/**
 * Whether the restore page has a minute to offer for this database of the registry: its latest ones may be missing, as
 * on a silent agent, the older ones are still there.
 */
export function restorableMinutes({ database, summary }: Watched): boolean {
  return summary !== undefined && database.window !== null && database.window.length > 0;
}

/** The state of a database in a word, the most urgent first. */
export function stateOf(watched: Watched): { tone: Tone; key: MessageKey } {
  const { agent, database } = watched;
  if (database.released) return { tone: "none", key: "monitoring.state.released" };
  if (agent.silent) return { tone: "err", key: "monitoring.state.silent" };
  if (database.restore?.refusal != null) return { tone: "err", key: "monitoring.state.refused" };
  if (database.window === null) return { tone: "none", key: "monitoring.state.waiting" };
  if (database.window.length === 0) return { tone: "err", key: "monitoring.state.nothing" };
  if (database.warnings.includes("backup-overdue")) return { tone: "warn", key: "monitoring.state.overdue" };
  if (database.warnings.includes("upload-lag")) return { tone: "warn", key: "monitoring.state.uploadLag" };
  if (database.warnings.includes("log-retained")) return { tone: "warn", key: "monitoring.state.logRetained" };
  return { tone: "ok", key: "monitoring.state.restorable" };
}

/** A failure of the list: what, why, since when, and where to act. */
export interface Failure {
  readonly id: string;
  readonly tone: "err" | "warn";
  readonly title: Said;
  readonly text: Said;
  /** Since when it lasts, in UTC; null when the interface cannot say. */
  readonly since: string | null;
  readonly to: { readonly name: "agents" | "databases" };
}

export interface Formats {
  readonly clock: (time: Date) => string;
  readonly date: (time: Date) => string;
  /** A short date and its time. */
  readonly dateTime: (time: Date) => string;
  readonly server: (name: string) => string;
}

/**
 * The failures the interface finds (docs/adr/0023), and each full backup older than its schedule allows: the agent
 * alerts on it, and the overview lists it beside them. The failures an agent finds go to the alert channel only.
 */
export function failuresOf(
  monitoring: Monitoring,
  watched: readonly Watched[],
  agents: readonly AgentSummary[],
  formats: Formats,
): Failure[] {
  const nameOf = (agent: string | null, database: string | null) =>
    watched.find((entry) => entry.agent.agent === agent && entry.database.database === database)?.label ?? database;
  const failures: Failure[] = monitoring.alerts.map((alert) => {
    const id = `${alert.kind}/${alert.agent ?? ""}/${alert.database ?? ""}`;
    const since = alert.since ?? null;
    switch (alert.kind) {
      case "agent-silent": {
        const agent = monitoring.agents.find((entry) => entry.agent === alert.agent);
        const server = alert.agent === null ? undefined : serverOf(alert.agent, agents);
        return {
          id,
          tone: "err",
          title:
            server === undefined
              ? { key: "monitoring.failure.silentAgent", values: { agent: alert.agent ?? "" } }
              : { key: "monitoring.failure.silent", values: { server: formats.server(server) } },
          text:
            agent === undefined || agent.stateWritten === null
              ? { key: "monitoring.failure.neverWrote" }
              : { key: "monitoring.failure.silentText", values: { time: formats.clock(new Date(agent.lastChange)) } },
          since: agent?.lastChange ?? since,
          to: { name: "agents" },
        };
      }
      case "repository-damaged": {
        const count = monitoring.issues.length;
        const where = alert.database === null ? undefined : nameOf(alert.agent, alert.database);
        return {
          id,
          tone: "err",
          title:
            where !== undefined && where !== null
              ? { key: "monitoring.failure.damagedOn", values: { name: where } }
              : count > 1
                ? { key: "monitoring.failure.damaged", values: { count } }
                : { key: "monitoring.failure.damagedOne" },
          text: { key: "monitoring.kinds.repositoryDamaged" },
          since,
          to: { name: "databases" },
        };
      }
      case "restore-refused":
        return {
          id,
          tone: "err",
          title: { key: "monitoring.failure.refused", values: { name: nameOf(alert.agent, alert.database) ?? "" } },
          text: { key: "monitoring.kinds.restoreRefused" },
          since,
          to: { name: "databases" },
        };
    }
  });
  for (const entry of watched) {
    const { database } = entry;
    if (!database.warnings.includes("backup-overdue") || database.latestFullBackup === null) continue;
    const latest = new Date(database.latestFullBackup);
    const expected = database.fullBackupExpected == null ? undefined : new Date(database.fullBackupExpected);
    failures.push({
      id: `backup-overdue/${entry.agent.agent}/${database.database}`,
      tone: "warn",
      title: { key: "monitoring.failure.overdue", values: { name: entry.label } },
      text:
        expected === undefined
          ? { key: "monitoring.failure.overdueText", values: { date: formats.date(latest) } }
          : {
              key: "monitoring.failure.overdueExpected",
              values: { date: formats.date(latest), expected: formats.dateTime(expected) },
            },
      since: database.fullBackupExpected ?? null,
      to: { name: "databases" },
    });
  }
  return failures;
}

/** The four figures at the top of the overview. */
export interface Figures {
  readonly databases: number;
  readonly servers: number;
  readonly restorable: number;
  /** The first database that a restore no longer reaches to the minute, and where its window stops. */
  readonly stops: { readonly name: string; readonly at: string | null } | undefined;
  readonly failures: number;
  readonly failingSince: string | null;
  /** The oldest moment a restore reaches, and its database. */
  readonly oldest: { readonly name: string; readonly at: string } | undefined;
}

export function figuresOf(watched: readonly Watched[], failures: readonly Failure[]): Figures {
  const followed = watched.filter((entry) => !entry.database.released);
  const stopped = followed.find((entry) => !restorableNow(entry));
  let oldest: Figures["oldest"];
  for (const entry of watched) {
    const start = entry.database.window?.[0]?.start;
    if (start !== undefined && (oldest === undefined || Date.parse(start) < Date.parse(oldest.at))) {
      oldest = { name: entry.label, at: start };
    }
  }
  const since = failures
    .map((failure) => failure.since)
    .filter((time): time is string => time !== null)
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  return {
    databases: followed.length,
    servers: new Set(followed.map((entry) => entry.agent.agent)).size,
    restorable: followed.filter(restorableNow).length,
    stops:
      stopped === undefined ? undefined : { name: stopped.label, at: stopped.database.window?.at(-1)?.end ?? null },
    failures: failures.length,
    failingSince: since ?? null,
    oldest,
  };
}

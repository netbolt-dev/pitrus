// What the server gives the plans of the two switchovers (docs/adr/0037), computed from the registry, the restore's
// summary and the repository: the agent's databases at each of their steps, the facts the confirmation lists, and the
// measures its warnings come from. No effect here: the service reads, these functions compute.

import type { AgentDatabaseSettings, DatabaseId, FullBackupPace, KeptOffFacts } from "@pitrus/core";

/** The value of the directive of a full backup that a copy back gives the agent, one per copy back. */
export function copyBackRequest(procedure: string): string {
  return `copy-back-${procedure}`;
}

/**
 * The agent's databases for a copy back: as they are, the original asked once for a full backup, which starts the
 * new chain its rewritten content needs (ADR 0029).
 *
 * @throws If the agent does not have the original among its databases, or has it abandoned.
 */
export function copyBackDatabases(
  databases: readonly AgentDatabaseSettings[],
  original: DatabaseId,
  procedure: string,
): AgentDatabaseSettings[] {
  const found = databases.find((database) => database.id === original);
  if (found === undefined || found.abandoned) {
    throw new Error("The agent does not protect the database a copy back writes into.");
  }
  return databases.map((database) =>
    database.id === original ? { ...database, fullBackupRequest: copyBackRequest(procedure) } : database,
  );
}

/** The agent's databases at the two steps of a repoint that deploy it (docs/adr/0036). */
export interface RepointDatabases {
  /** The original marked abandoned, the copy left out: the agent releases the original. */
  readonly abandonOriginal: AgentDatabaseSettings[];
  /** The copy added, the original still abandoned until its chains are deleted: the agent tracks the copy. */
  readonly trackCopy: AgentDatabaseSettings[];
}

/**
 * The agent's databases for a repoint, from those the registry gives it, whatever the state the repoint left them in:
 * the same at every run of the plan.
 *
 * @throws If the agent does not have the original among its databases, or the copy's identifier is the original's.
 */
export function repointDatabases(
  databases: readonly AgentDatabaseSettings[],
  original: DatabaseId,
  copy: AgentDatabaseSettings,
): RepointDatabases {
  if (copy.id === original) throw new Error("The copy of a repoint takes an identifier of its own.");
  if (!databases.some((database) => database.id === original)) {
    throw new Error("The agent does not have the database a repoint leaves.");
  }
  const others = databases
    .filter((database) => database.id !== copy.id)
    .map((database) => (database.id === original ? { ...database, abandoned: true } : database));
  return { abandonOriginal: others, trackCopy: [...others, { ...copy, abandoned: false }] };
}

/** What a restore summary says the copy keeps off for good, as far as the repoint is concerned. */
export interface SummaryFacts {
  readonly secretCommands: readonly string[];
  readonly leftOutVariables: readonly string[];
  readonly subscriptions: readonly { readonly database: string; readonly subscription: string }[];
}

/** The facts of the restore summary the repoint's confirmation lists, with their remedies; none without a summary. */
export function keptOffFacts(summary: SummaryFacts | null | undefined): KeptOffFacts {
  return {
    secretCommands: [...(summary?.secretCommands ?? [])],
    leftOutVariables: [...(summary?.leftOutVariables ?? [])],
    subscriptions: (summary?.subscriptions ?? []).map(({ database, subscription }) => ({ database, subscription })),
  };
}

/**
 * How long the copy's first full backup should last, in whole seconds, from the pace of the original's latest one
 * (`latestFullBackup` of its chains): the copy holds the same data.
 */
export function fullBackupSeconds(pace: FullBackupPace | undefined): number | undefined {
  return pace === undefined ? undefined : Math.max(1, Math.round(pace.seconds));
}

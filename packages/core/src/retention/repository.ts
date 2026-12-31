// The retention over a whole repository (docs/adr/0010, docs/adr/0035): the computations of `retention.ts` run by
// database, and the interface runs them on every database a verification accepted, to know what Pitrus deletes now,
// what blocks it, and which of the absences the verification found the retention explains.

import type { ChainIndex } from "../repository/chain-index.js";
import type { RepositoryIssue } from "../repository/verification.js";
import type { AgentId, ChainId, DatabaseId } from "../repository/layout.js";
import type { Engine } from "../seams/engine.js";
import {
  blockingChains,
  type ChainDeletion,
  chainsToDelete,
  type LifecycleRule,
  removedByRetention,
  type RetentionPolicy,
} from "./retention.js";

/** The path of a chain, `<agent>/<database>/<chain>`, as the progress of a verification names it. */
export function chainPath(chain: Pick<ChainIndex, "agent" | "database" | "chain">): string {
  return `${chain.agent}/${chain.database}/${chain.chain}`;
}

/** The chains of one database. */
export interface DatabaseChains {
  readonly agent: AgentId;
  readonly database: DatabaseId;
  readonly chains: readonly ChainIndex[];
}

/** Groups chains by database, in the order of their agents and databases. */
export function chainsByDatabase(chains: readonly ChainIndex[]): readonly DatabaseChains[] {
  const groups = new Map<string, { agent: AgentId; database: DatabaseId; chains: ChainIndex[] }>();
  for (const chain of chains) {
    const key = `${chain.agent}/${chain.database}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { agent: chain.agent, database: chain.database, chains: [chain] });
    else group.chains.push(chain);
  }
  return [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, group]) => group);
}

/** What the retention of a repository is computed from. */
export interface RepositoryRetentionInput {
  /** The chains a verification accepted, of every agent. */
  readonly chains: readonly ChainIndex[];
  /** The keys of the objects that verification refused or found missing. */
  readonly unusable?: ReadonlySet<string>;
  /** The retention of a database: one may keep its backups for less than the others (docs/adr/0063). */
  readonly policy: (agent: AgentId, database: DatabaseId) => RetentionPolicy;
  /** The engine of a name; a database whose engine the interface lacks is left alone. */
  readonly engine: (name: string) => Engine | undefined;
  readonly now: Date;
  /**
   * Whether a database is abandoned: deactivated, or of an agent retired. Its newest chain is no longer kept for
   * itself (`chainsToDelete`).
   */
  readonly abandoned?: (agent: AgentId, database: DatabaseId) => boolean;
}

/** A deletion of chains of one database. */
export interface DatabaseDeletion {
  readonly agent: AgentId;
  readonly database: DatabaseId;
  readonly deletions: readonly ChainDeletion[];
}

/** An old open chain that stops the retention of a database. */
export interface RetentionBlock {
  readonly agent: AgentId;
  readonly database: DatabaseId;
  readonly chains: readonly ChainId[];
}

/** What the retention of a repository gives now. */
export interface RepositoryRetention {
  /** What Pitrus deletes now, by database: nothing but with the `pitrus` policy. */
  readonly deletions: readonly DatabaseDeletion[];
  /**
   * The databases whose deletions an open chain older than the newest one stops, whatever the policy: the chain is
   * never deleted, nor anything after it. Signalled on the screens, with the `pitrus` policy only.
   */
  readonly blocked: readonly RetentionBlock[];
}

function engineOf(chains: readonly ChainIndex[], engine: (name: string) => Engine | undefined): Engine | undefined {
  const newest = chains.reduce<ChainIndex | undefined>(
    (latest, chain) => (latest === undefined || chain.written > latest.written ? chain : latest),
    undefined,
  );
  return newest === undefined ? undefined : engine(newest.engine.name);
}

/** What the retention deletes now, and what blocks it, over every database of a repository. */
export function repositoryRetention(input: RepositoryRetentionInput): RepositoryRetention {
  const deletions: DatabaseDeletion[] = [];
  const blocked: RetentionBlock[] = [];
  for (const { agent, database, chains } of chainsByDatabase(input.chains)) {
    const policy = input.policy(agent, database);
    if (policy.kind !== "pitrus") continue;
    const engine = engineOf(chains, input.engine);
    if (engine === undefined) continue;
    const blocking = blockingChains(chains);
    if (blocking.length > 0) blocked.push({ agent, database, chains: blocking });
    const chosen = chainsToDelete(chains, policy.keep, {
      engine,
      now: input.now,
      ...(input.unusable === undefined ? {} : { unusable: input.unusable }),
      abandoned: input.abandoned?.(agent, database) === true,
    });
    if (chosen.length > 0) deletions.push({ agent, database, deletions: chosen });
  }
  return { deletions, blocked };
}

/** What explaining the absences takes. */
export interface AbsencesInput {
  /** The issues of the latest verification. */
  readonly issues: readonly RepositoryIssue[];
  /**
   * The chains known to have listed the objects now absent: those the previous verification accepted, and those the
   * latest one accepted, whose index still lists the objects gone. Only their dates count, never which objects are
   * present, so that an absence never explains itself.
   */
  readonly chains: readonly ChainIndex[];
  /**
   * The rules of the bucket that explain an absence: those in force when they are the retention, and those it held
   * before (`followRules`), whatever the retention now.
   */
  readonly rules: readonly LifecycleRule[];
  readonly engine: (name: string) => Engine | undefined;
  readonly now: Date;
  /**
   * The chains Pitrus deletes or deleted, `<agent>/<database>/<chain>`, with the keys of their objects, as the
   * interface records them before the first deletion: once a chain's index is gone, no verification lists it, and the
   * agent's state may still name it until the agent notices.
   */
  readonly deleted?: ReadonlyMap<string, readonly string[]>;
}

/** The kinds of issue a deletion leaves: an object gone, an index gone, an index shorter than already seen. */
const DELETION_ISSUES: ReadonlySet<RepositoryIssue["kind"]> = new Set([
  "missing-object",
  "missing-index",
  "rolled-back",
]);

/**
 * The keys of the issues the retention explains:
 * - every absence of a chain Pitrus recorded before deleting it, its index gone or cut short included, whatever the
 *   policy now: Pitrus deleted it, or deletes it, and only the chains it recorded (a chain it would delete but did
 *   not, in the 24 hours after a change or with a key refused, is not explained: its absence is an attack or a fault);
 * - an object the bucket's rules may have expired while they were in force (`removedByRetention`).
 * Every other issue stays, and is alerted on.
 */
export function explainAbsences(input: AbsencesInput): ReadonlySet<string> {
  const explained = new Set<string>();
  const recorded = new Set<string>();
  for (const [path, keys] of input.deleted ?? new Map<string, readonly string[]>()) {
    recorded.add(path);
    for (const key of keys) recorded.add(key);
  }
  for (const issue of input.issues) {
    if (DELETION_ISSUES.has(issue.kind) && recorded.has(issue.key)) explained.add(issue.key);
  }
  if (input.rules.length === 0) return explained;
  const missing = new Set(input.issues.filter((issue) => issue.kind === "missing-object").map((issue) => issue.key));
  if (missing.size === 0) return explained;
  for (const { chains } of chainsByDatabase(knownChains(input.chains))) {
    const engine = engineOf(chains, input.engine);
    if (engine === undefined) continue;
    for (const key of removedByRetention(
      missing,
      chains,
      { kind: "lifecycle-rules", rules: input.rules },
      { engine, now: input.now },
    )) {
      explained.add(key);
    }
  }
  return explained;
}

// Each chain once, as first given.
function knownChains(chains: readonly ChainIndex[]): readonly ChainIndex[] {
  const seen = new Set<string>();
  return chains.filter((chain) => {
    const path = chainPath(chain);
    if (seen.has(path)) return false;
    seen.add(path);
    return true;
  });
}

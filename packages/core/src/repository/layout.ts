// Where each object lives in a repository (docs/adr/0008-repository-format.md). Keys are relative to the repository:
// the adapter of the object storage puts them under the installation's prefix. They name no platform and no engine:
// Pitrus's own identifiers, and the engine's opaque texts (lineages, segment names) in an escaped form.

import type { Lineage } from "../seams/engine.js";

declare const agentIdBrand: unique symbol;
declare const databaseIdBrand: unique symbol;
declare const chainIdBrand: unique symbol;

/** The identifier Pitrus gives an agent when it installs it, the first part of the keys of everything it writes. */
export type AgentId = string & { readonly [agentIdBrand]: true };
/** The identifier Pitrus gives a database at activation (glossary: database ID). */
export type DatabaseId = string & { readonly [databaseIdBrand]: true };
/** The identifier an agent gives a chain when it starts it. */
export type ChainId = string & { readonly [chainIdBrand]: true };

// Lower-case letters, digits and single hyphens, as the names of resources (seams/values.ts), at most 63 characters.
const IDENTIFIER = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const MAX_IDENTIFIER_LENGTH = 63;

/** The folder of the tool backups, which no agent may take as its identifier. */
export const INTERFACE_FOLDER = "interface";
/**
 * The folder of what a restore gives its jobs to read (docs/adr/0040), one folder per restore, which no agent may take
 * as its identifier.
 */
export const RESTORES_FOLDER = "restores";
/**
 * The small object the interface writes and reads back to try a storage (docs/adr/0057), at the top of the
 * repository: its name starts with a dot, which no identifier does, so nothing that reads the repository takes it for
 * an agent's.
 */
export const STORAGE_TRIAL_KEY = ".pitrus-storage-trial";

/** The objects and folders of an agent's folder, which no database may take as its identifier. */
const AGENT_OBJECTS = ["agent", "state", "states"];

/**
 * How many states an agent writes under one key (docs/adr/0061): one key an hour at one state a minute, so that no key
 * holds more than sixty versions in a bucket that keeps them, whatever its rules and its lock.
 */
export const STATES_PER_KEY = 60;

function identifier(text: string, what: string, reserved: readonly string[]): string {
  if (!IDENTIFIER.test(text) || text.length > MAX_IDENTIFIER_LENGTH) {
    throw new Error(
      `An ${what} holds lower-case letters, digits and single hyphens, at most ${String(MAX_IDENTIFIER_LENGTH)} characters.`,
    );
  }
  if (reserved.includes(text)) {
    throw new Error(`An ${what} cannot be ${reserved.join(" or ")}: the repository uses that name.`);
  }
  return text;
}

/**
 * Reads an agent identifier.
 *
 * @throws If it holds anything but lower-case letters, digits and single hyphens, is longer than 63 characters, or is
 *   `interface`.
 */
export function agentId(text: string): AgentId {
  return identifier(text, "agent identifier", [INTERFACE_FOLDER, RESTORES_FOLDER]) as AgentId;
}

/**
 * Reads a database identifier.
 *
 * @throws As {@link agentId}, and if it is `agent`, `state` or `states`.
 */
export function databaseId(text: string): DatabaseId {
  return identifier(text, "database identifier", AGENT_OBJECTS) as DatabaseId;
}

/**
 * Reads a chain identifier.
 *
 * @throws As {@link agentId}, without reserved names.
 */
export function chainId(text: string): ChainId {
  return identifier(text, "chain identifier", []) as ChainId;
}

// An opaque text of the engine in a key: the letters, digits, "_" and "-" as they are, every other byte of its UTF-8
// as %XX. No "/" nor "." remains, so the text stays one level of the key and never runs into the suffixes that
// follow it, and two texts never give the same key.
const KEPT = /^[A-Za-z0-9_-]$/u;
const MAX_ESCAPED_LENGTH = 255;

/**
 * Escapes an opaque text for a key.
 *
 * @throws If the text is empty, is not well-formed Unicode, or escapes to more than 255 characters.
 */
export function escapeKeyPart(text: string): string {
  if (text.length === 0) {
    throw new Error("An opaque text in a key is not empty.");
  }
  if (!text.isWellFormed()) {
    // A lone surrogate would be encoded as U+FFFD, and share its key with the text that holds U+FFFD there.
    throw new Error("An opaque text in a key is well-formed Unicode: it holds no lone surrogate.");
  }
  let escaped = "";
  for (const character of text) {
    if (KEPT.test(character)) {
      escaped += character;
    } else {
      for (const byte of new TextEncoder().encode(character)) {
        escaped += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
      }
    }
  }
  if (escaped.length > MAX_ESCAPED_LENGTH) {
    throw new Error(`An opaque text in a key holds at most ${String(MAX_ESCAPED_LENGTH)} characters once escaped.`);
  }
  return escaped;
}

/**
 * The key of a restore's inputs (docs/adr/0040): the objects its job downloads and the files it writes beside them,
 * written by the restore, which its job reads and checks against the digest it is given.
 */
export function restoreInputsKey(restore: string): string {
  return `${RESTORES_FOLDER}/${identifier(restore, "identifier of a restore", [])}/inputs`;
}

/** The folder of every object of an agent. */
export function agentPrefix(agent: AgentId): string {
  return `${agent}/`;
}

/** The key of an agent's certificate, with its public signing key. */
export function agentKey(agent: AgentId): string {
  return `${agent}/agent`;
}

// Ten digits, so that the parts of an index and the keys of the states list in their order: an index can hold ten
// billion parts.
const PART_DIGITS = 10;
const PART_PATTERN = /^\d{10}$/u;

/**
 * The key of an agent's state in the first layout, which the agents before docs/adr/0061 wrote over at each state, and
 * which readers still read.
 */
export function firstLayoutStateKey(agent: AgentId): string {
  return `${agent}/state`;
}

/** The folder of an agent's states. */
export function statesPrefix(agent: AgentId): string {
  return `${agent}/states/`;
}

/**
 * The key of the state of a sequence: `<agent>/states/<n>`, n the sequence divided by {@link STATES_PER_KEY}, with ten
 * digits, so that the keys list in the order of their states.
 */
export function stateKey(agent: AgentId, sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 0 || sequence >= STATES_PER_KEY * 10 ** PART_DIGITS) {
    throw new Error("A state's sequence is a non-negative integer, of at most ten digits once divided into its key.");
  }
  return `${statesPrefix(agent)}${String(Math.floor(sequence / STATES_PER_KEY)).padStart(PART_DIGITS, "0")}`;
}

/** Whether a key is one of an agent's states, of either layout. */
export function isStateKey(agent: AgentId, key: string): boolean {
  if (key === firstLayoutStateKey(agent)) return true;
  const prefix = statesPrefix(agent);
  return key.startsWith(prefix) && PART_PATTERN.test(key.slice(prefix.length));
}

/** The folder of a database's objects, under its agent. */
export function databasePrefix(agent: AgentId, database: DatabaseId): string {
  return `${agent}/${database}/`;
}

/** The folder of a chain. */
export function chainPrefix(agent: AgentId, database: DatabaseId, chain: ChainId): string {
  return `${databasePrefix(agent, database)}chains/${chain}/`;
}

/** The folder of a chain's index, whose parts are numbered from 0. */
export function indexPrefix(agent: AgentId, database: DatabaseId, chain: ChainId): string {
  return `${chainPrefix(agent, database, chain)}index/`;
}

/** The key of a part of a chain's index. */
export function indexPartKey(agent: AgentId, database: DatabaseId, chain: ChainId, part: number): string {
  if (!Number.isSafeInteger(part) || part < 0 || part >= 10 ** PART_DIGITS) {
    throw new Error("An index part is numbered from 0, with at most ten digits.");
  }
  return `${indexPrefix(agent, database, chain)}${String(part).padStart(PART_DIGITS, "0")}`;
}

/** The number of an index part from the last level of its key, or undefined if that is not one. */
export function indexPartNumber(name: string): number | undefined {
  return PART_PATTERN.test(name) ? Number(name) : undefined;
}

/** The key of a chain's private key, sealed to the master key. */
export function sealedKeyKey(agent: AgentId, database: DatabaseId, chain: ChainId): string {
  return `${chainPrefix(agent, database, chain)}key`;
}

/** The key of a backup of a chain: number 0 is the full backup, the next ones are incremental. */
export function backupKey(agent: AgentId, database: DatabaseId, chain: ChainId, backup: number): string {
  return `${chainPrefix(agent, database, chain)}backup-${String(backup)}`;
}

/** The key of the basis of a backup: what the next incremental backup builds on. */
export function basisKey(agent: AgentId, database: DatabaseId, chain: ChainId, backup: number): string {
  return `${backupKey(agent, database, chain, backup)}.basis`;
}

/** The folder of a database's log segments of one lineage. */
export function logPrefix(agent: AgentId, database: DatabaseId, lineage: Lineage): string {
  return `${databasePrefix(agent, database)}log/${escapeKeyPart(lineage)}/`;
}

/** The key of a complete segment, named with the chain whose key encrypts it. */
export function segmentKey(
  agent: AgentId,
  database: DatabaseId,
  lineage: Lineage,
  segment: string,
  encryptedWith: ChainId,
): string {
  return `${logPrefix(agent, database, lineage)}${escapeKeyPart(segment)}.${encryptedWith}`;
}

/**
 * The key of one upload of the current segment: each upload is an object of its own, never overwritten, numbered by
 * the agent, and named with the chain whose key encrypts it.
 */
export function currentSegmentKey(
  agent: AgentId,
  database: DatabaseId,
  lineage: Lineage,
  segment: string,
  encryptedWith: ChainId,
  upload: number,
): string {
  if (!Number.isSafeInteger(upload) || upload < 0) {
    throw new Error("An upload of the current segment is numbered by a non-negative integer.");
  }
  return `${segmentKey(agent, database, lineage, segment, encryptedWith)}.current-${String(upload)}`;
}

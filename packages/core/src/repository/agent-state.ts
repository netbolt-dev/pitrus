// The state an agent writes regularly, signed with its key (docs/adr/0008-repository-format.md): when it last uploaded,
// how far behind it is, and the chains it keeps with the number of parts of each index, which lets a reader notice an
// index rolled back to an older part or deleted. It is stored under a new key every sixty states, never over one key
// without end (docs/adr/0061), and `findAgentState` finds the newest.

import type { SigningKey, VerifyingKey } from "../trust/signing-keys.js";
import { RepositoryError } from "./errors.js";
import {
  agentId as parseAgentId,
  type AgentId,
  chainId,
  type ChainId,
  databaseId,
  type DatabaseId,
  firstLayoutStateKey,
  isStateKey,
  stateKey,
} from "./layout.js";
import type { ObjectStorage } from "./object-storage.js";
import { type Fields, parseTime, writeTime } from "./schema.js";
import { readDocumentBytes, readSignedDocument, writeSignedDocument } from "./signed-document.js";

/** A chain an agent keeps, with how many parts its index had when the state was written. */
export interface ChainState {
  readonly chain: ChainId;
  readonly parts: number;
}

/** What an agent reports of one protected database. */
export interface DatabaseState {
  readonly database: DatabaseId;
  /** The chains of the database the agent keeps, oldest first. */
  readonly chains: readonly ChainState[];
  /** When the agent last uploaded an object of the database. */
  readonly lastUpload?: Date;
  /** How far, in seconds, the uploads are behind the database. */
  readonly uploadLagSeconds?: number;
  /** How many bytes of log the database retains for the agent. */
  readonly retainedLogBytes?: number;
  /**
   * Set on a database the agent's settings mark abandoned, once the agent has released what the database kept for it
   * and closed its chains durably. Written only when true.
   */
  readonly released?: true;
}

/** An agent's state. */
export interface AgentState {
  readonly agent: AgentId;
  /** Increases with each state the agent writes, so that an older state is noticed. */
  readonly sequence: number;
  /** When the agent wrote it: a state that stops changing is a silent agent. */
  readonly written: Date;
  readonly databases: readonly DatabaseState[];
}

/** Writes an agent's state, signed with the agent's key. */
export function writeAgentState(state: AgentState, signingKey: SigningKey): Uint8Array {
  return writeSignedDocument(
    "agent-state",
    {
      agent: parseAgentId(state.agent),
      sequence: state.sequence,
      written: writeTime(state.written),
      databases: state.databases.map((database) => ({
        database: databaseId(database.database),
        chains: database.chains.map((chain) => ({ chain: chainId(chain.chain), parts: chain.parts })),
        ...(database.lastUpload === undefined ? {} : { lastUpload: writeTime(database.lastUpload) }),
        ...(database.uploadLagSeconds === undefined ? {} : { uploadLagSeconds: database.uploadLagSeconds }),
        ...(database.retainedLogBytes === undefined ? {} : { retainedLogBytes: database.retainedLogBytes }),
        ...(database.released === true ? { released: true } : {}),
      })),
    },
    signingKey,
  );
}

function readDatabaseState(fields: Fields): DatabaseState {
  const database = fields.parsed("database", databaseId);
  const chains = fields.objects("chains").map((chain) => {
    const value = { chain: chain.parsed("chain", chainId), parts: chain.count("parts") };
    chain.end();
    return value;
  });
  const lastUpload = fields.optional("lastUpload", (field) => fields.parsed(field, parseTime));
  const uploadLagSeconds = fields.optional("uploadLagSeconds", (field) => fields.count(field));
  const retainedLogBytes = fields.optional("retainedLogBytes", (field) => fields.count(field));
  const released = fields.optional("released", (field): true => {
    if (!fields.boolean(field)) fields.fail(field, "is written only when true");
    return true;
  });
  fields.end();
  return {
    database,
    chains,
    ...(lastUpload === undefined ? {} : { lastUpload }),
    ...(uploadLagSeconds === undefined ? {} : { uploadLagSeconds }),
    ...(retainedLogBytes === undefined ? {} : { retainedLogBytes }),
    ...(released === undefined ? {} : { released }),
  };
}

/**
 * Reads a state stored under `key`, and checks that the agent's key signed it, that it names that agent, and that its
 * sequence is one of its key's, or that the key is the one of the first layout.
 *
 * @throws {RepositoryError} As any signed document, and `invalid-document` if it names another agent or another key.
 */
export function readAgentState(bytes: Uint8Array, signingKey: VerifyingKey, agent: AgentId, key: string): AgentState {
  const fields = readSignedDocument(bytes, "agent-state", signingKey, key);
  if (fields.parsed("agent", parseAgentId) !== agent) {
    fields.fail("agent", "names another agent than the one whose folder holds the state");
  }
  const sequence = fields.count("sequence");
  if (key !== firstLayoutStateKey(agent) && key !== stateKey(agent, sequence)) {
    fields.fail("sequence", "is not one of the states its key holds");
  }
  const state: AgentState = {
    agent,
    sequence,
    written: fields.parsed("written", parseTime),
    databases: fields.objects("databases").map(readDatabaseState),
  };
  fields.end();
  return state;
}

/**
 * How many state objects that do not verify the search goes past, the newest first, before it gives up: enough for
 * one being written by a later version, not so many that objects written by someone else make each reading long.
 */
const MAX_STATE_REFUSALS = 3;

/** The newest state of an agent, as `findAgentState` found it. */
export interface AgentStateReading {
  /** The newest state that verified; undefined if the agent never wrote one, or none verified. */
  readonly state?: AgentState;
  /** Where it is stored. */
  readonly key?: string;
  /** The state objects refused on the way, the newest first. */
  readonly refusals: readonly RepositoryError[];
  /** Every state object of the agent found, of both layouts, in the order of their keys. */
  readonly keys: readonly string[];
}

/**
 * Finds the state an agent wrote last (docs/adr/0061): the state of the highest key of `<agent>/states/` that
 * verifies, going down past at most three refused, and the state of the first layout, `<agent>/state`, when it is
 * there, whichever has the higher sequence. One listing from `<agent>/state` gives the keys of both layouts, unless
 * `keys` gives them already, from a listing of the agent's folder.
 *
 * @throws The errors of the storage itself (network, access); a state that does not verify is a refusal, not an error.
 */
export async function findAgentState(
  storage: ObjectStorage,
  agent: AgentId,
  signingKey: VerifyingKey,
  options: { readonly keys?: Iterable<string> } = {},
): Promise<AgentStateReading> {
  const listed: string[] = [];
  if (options.keys === undefined) {
    for await (const key of storage.list(firstLayoutStateKey(agent))) listed.push(key);
  } else {
    listed.push(...options.keys);
  }
  const keys = listed.filter((key) => isStateKey(agent, key)).sort();
  const firstLayout = firstLayoutStateKey(agent);
  const refusals: RepositoryError[] = [];
  let found: { readonly state: AgentState; readonly key: string } | undefined;

  const read = async (key: string): Promise<AgentState | undefined> => {
    try {
      const bytes = await readDocumentBytes(storage, key);
      // Deleted since the listing: an older state, which the agent let go.
      return bytes === undefined ? undefined : readAgentState(bytes, signingKey, agent, key);
    } catch (error) {
      if (!(error instanceof RepositoryError)) throw error;
      refusals.push(error);
      return undefined;
    }
  };

  for (const key of keys.filter((candidate) => candidate !== firstLayout).reverse()) {
    if (refusals.length >= MAX_STATE_REFUSALS) break;
    const state = await read(key);
    if (state !== undefined) {
      found = { state, key };
      break;
    }
  }
  if (keys.includes(firstLayout)) {
    const state = await read(firstLayout);
    if (state !== undefined && (found === undefined || state.sequence > found.state.sequence)) {
      found = { state, key: firstLayout };
    }
  }
  return { ...(found === undefined ? {} : { state: found.state, key: found.key }), refusals, keys };
}

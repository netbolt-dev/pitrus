// The state an agent writes regularly under `<agent>/state`, signed with its key (docs/adr/0008-repository-format.md):
// when it last uploaded, how far behind it is, and the chains it keeps with the number of parts of each index, which
// lets a reader notice an index rolled back to an older part or deleted.

import type { SigningKey, VerifyingKey } from "../trust/signing-keys.js";
import {
  agentId as parseAgentId,
  type AgentId,
  chainId,
  type ChainId,
  databaseId,
  type DatabaseId,
  stateKey,
} from "./layout.js";
import { type Fields, parseTime, writeTime } from "./schema.js";
import { readSignedDocument, writeSignedDocument } from "./signed-document.js";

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
 * Reads the state stored under `<agent>/state`, and checks that the agent's key signed it and that it names that
 * agent.
 *
 * @throws {RepositoryError} As any signed document, and `invalid-document` if it names another agent.
 */
export function readAgentState(bytes: Uint8Array, signingKey: VerifyingKey, agent: AgentId): AgentState {
  const fields = readSignedDocument(bytes, "agent-state", signingKey, stateKey(agent));
  if (fields.parsed("agent", parseAgentId) !== agent) {
    fields.fail("agent", "names another agent than the one whose folder holds the state");
  }
  const state: AgentState = {
    agent,
    sequence: fields.count("sequence"),
    written: fields.parsed("written", parseTime),
    databases: fields.objects("databases").map(readDatabaseState),
  };
  fields.end();
  return state;
}

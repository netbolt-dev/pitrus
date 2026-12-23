// The passwords of the replication users (docs/adr/0027): derived from the signing key of the agent that connects
// with them, never stored. The agent holds its signing key anyway; the interface holds it for the time of a procedure,
// when the activation job sets the password again.

import { base64urlnopad } from "@scure/base";

import type { AgentId, DatabaseId } from "../repository/layout.js";
import { Secret } from "../seams/values.js";
import type { SigningKey } from "./signing-keys.js";

/** The label of the derivation, before the agent, the database and the generation. Versioned. */
export const REPLICATION_PASSWORD_LABEL = "pitrus replication password v1";

/**
 * The password of the replication user of a database: HKDF-SHA-256 of the agent's signing key with the info
 * `pitrus replication password v1`, the agent, the database and the generation, one per line; 32 bytes in base64url
 * without padding, 43 letters, digits, `-` and `_`, which no shell, URL or platform quotes.
 *
 * @param generation A whole number from 1, kept without secret with the protected database: raising it gives the
 *   database a new password without a new agent.
 * @throws If the generation is not a whole number from 1.
 */
export function replicationPassword(
  signingKey: SigningKey,
  agent: AgentId,
  database: DatabaseId,
  generation: number,
): Secret {
  if (!Number.isSafeInteger(generation) || generation < 1) {
    throw new Error("The generation of a replication password is a whole number from 1.");
  }
  const bytes = signingKey.deriveSecret(
    `${REPLICATION_PASSWORD_LABEL}\n${agent}\n${database}\n${String(generation)}`,
    32,
  );
  try {
    return Secret.of(base64urlnopad.encode(bytes));
  } finally {
    bytes.fill(0);
  }
}

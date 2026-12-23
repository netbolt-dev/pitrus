// The root of trust of a repository (docs/adr/0009-certify-agents-with-a-key-derived-from-the-master-key.md): the
// certification key, derived from the master private key alone, certifies the signing key of each agent; each agent
// signs its indexes and its state. An installation that holds only the master key verifies everything from there.

import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";

import { type PrivateKey, privateKeySeed } from "../encryption/keys.js";
import { RepositoryError } from "../repository/errors.js";
import { agentId, type AgentId, agentKey } from "../repository/layout.js";
import { parseTime, writeTime } from "../repository/schema.js";
import { readSignedDocument, writeSignedDocument } from "../repository/signed-document.js";
import { parseVerifyingKey, SigningKey, type VerifyingKey } from "./signing-keys.js";

/**
 * The label of the derivation of the certification key, the `info` of HKDF. Versioned: another derivation would take
 * another label, and give another key.
 */
export const CERTIFICATION_KEY_LABEL = "pitrus certification key v1";

/**
 * Derives the certification key from the master private key: HKDF-SHA-256 (RFC 5869) of the 32 bytes the master
 * key's text encodes, with no salt and the info {@link CERTIFICATION_KEY_LABEL}, gives the 32-byte secret key of an
 * Ed25519 key (RFC 8032). The same master key always gives the same certification key, in any browser and in
 * Node.js; nothing about it is stored.
 */
export function deriveCertificationKey(masterKey: PrivateKey): SigningKey {
  const seed = privateKeySeed(masterKey);
  const derived = hkdf(sha256, seed, undefined, new TextEncoder().encode(CERTIFICATION_KEY_LABEL), 32);
  seed.fill(0);
  const key = SigningKey.fromSeed(derived);
  derived.fill(0);
  return key;
}

/** What a certificate states: this agent signs with this key. */
export interface AgentCertificate {
  readonly agent: AgentId;
  readonly signingKey: VerifyingKey;
  /** When the interface certified the key. */
  readonly issued: Date;
}

/**
 * Writes an agent's certificate, signed by the certification key, as stored under `<agent>/agent`. An agent has one
 * signing key for its whole life: a new key goes with a new agent identifier, so that the indexes signed by the old
 * key stay verifiable.
 */
export function certifyAgent(certificate: AgentCertificate, certificationKey: SigningKey): Uint8Array {
  return writeSignedDocument(
    "agent-certificate",
    {
      agent: agentId(certificate.agent),
      signingKey: parseVerifyingKey(certificate.signingKey),
      issued: writeTime(certificate.issued),
    },
    certificationKey,
  );
}

/**
 * Reads the certificate stored under `<agent>/agent`, and checks that the certification key signed it and that it
 * names that agent.
 *
 * @throws {RepositoryError} `uncertified-agent` if the certification key did not sign it; `invalid-document` or
 *   `unsupported-format` as any signed document, and if it names another agent.
 */
export function readAgentCertificate(
  bytes: Uint8Array,
  certificationKey: VerifyingKey,
  agent: AgentId,
): AgentCertificate {
  const key = agentKey(agent);
  let fields;
  try {
    fields = readSignedDocument(bytes, "agent-certificate", certificationKey, key);
  } catch (error) {
    if (error instanceof RepositoryError && error.kind === "invalid-signature") {
      throw new RepositoryError("uncertified-agent", key, "The certification key did not sign this agent's key.");
    }
    throw error;
  }
  const named = fields.parsed("agent", agentId);
  if (named !== agent) {
    fields.fail("agent", "names another agent than the one whose folder holds the certificate");
  }
  const certificate: AgentCertificate = {
    agent,
    signingKey: fields.parsed("signingKey", parseVerifyingKey),
    issued: fields.parsed("issued", parseTime),
  };
  fields.end();
  return certificate;
}

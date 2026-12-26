// The rescue copies of the agents' signing keys (docs/adr/0057): each key sealed to the master key, whose private half
// is in the rescue file, so that whoever lost every way in can still change an agent. An agent installed now gets its
// copy at once; one installed before gets it here, the next time its key can be opened.

import { agentId, parsePublicKey, type PublicKey, sealSecret, type SigningKey, signRescueCopy } from "@pitrus/core";

import { api, type SignedRescueCopy } from "../api.js";
import { toBase64url } from "./encoding.js";

/** Seals the signing key of an agent to the master key, and signs the copy with it. */
export async function rescueCopyOf(
  agent: string,
  signingKey: SigningKey,
  masterPublicKey: PublicKey,
  installationId: string,
): Promise<SignedRescueCopy> {
  const label = { installationId, usage: "agent-signing-key" as const, agent: agentId(agent) };
  const sealed = await sealSecret(signingKey.toText().reveal(), masterPublicKey, label);
  const signature = signRescueCopy({ installationId, agent: label.agent, sealed }, signingKey);
  return { sealed, signature: toBase64url(signature) };
}

/** What the browser has open, as this file needs it (`UnlockedKeys`). */
export interface OpenedKeys {
  readonly withoutRescueCopy: { readonly masterPublicKey: string; readonly agents: Record<string, string> } | null;
  masterKey(expected: PublicKey): Promise<unknown>;
  signingKey(agent: string): Promise<SigningKey | undefined>;
}

let underWay = false;

/**
 * Makes the copies still missing of the keys this browser has just opened. Beside the action that opened them, which
 * it neither delays nor fails: whatever goes wrong, the next opening tries again, and the settings name the agents that
 * still lack their copy.
 */
export function coverAgents(keys: OpenedKeys, installationId: string): void {
  const missing = keys.withoutRescueCopy;
  if (missing === null || underWay) return;
  underWay = true;
  void makeCopies(keys, missing, installationId)
    .catch(() => undefined)
    .finally(() => {
      underWay = false;
    });
}

async function makeCopies(
  keys: OpenedKeys,
  missing: NonNullable<OpenedKeys["withoutRescueCopy"]>,
  installationId: string,
): Promise<void> {
  const masterPublicKey = parsePublicKey(missing.masterPublicKey);
  // Checked against the master key Pitrus keeps for this administrator, when it does: a refusal stops here.
  await keys.masterKey(masterPublicKey);
  const copies: Record<string, SignedRescueCopy> = {};
  for (const [agent, verifyingKey] of Object.entries(missing.agents)) {
    const key = await keys.signingKey(agent);
    // A copy of another key would give nothing back, and nobody would know before the day it serves.
    if (key?.verifyingKey === verifyingKey) {
      copies[agent] = await rescueCopyOf(agent, key, masterPublicKey, installationId);
    }
  }
  if (Object.keys(copies).length > 0) {
    await api.addRescueCopies(copies);
  }
}

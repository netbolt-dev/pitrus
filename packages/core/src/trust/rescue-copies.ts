// The rescue copy of an agent's signing key (docs/adr/0057): the key sealed to the master key, once, so that whoever
// lost every way in and holds the rescue file gets it back. The server, which keeps the copy, cannot open it. The key
// itself signs the copy: only who opened the key makes one, and a session alone cannot leave a false copy in its
// place, which nobody would see before the day it serves.

import type { AgentId } from "../repository/layout.js";
import type { SigningKey, VerifyingKey } from "./signing-keys.js";
import { verifySignature } from "./signing-keys.js";

export interface RescueCopy {
  readonly installationId: string;
  readonly agent: AgentId;
  /** The signing key, sealed to the master key with its label (sealed-secrets.ts): base64url. */
  readonly sealed: string;
}

/** What the agent's key signs. Versioned, and bound to the installation and the agent. */
function rescueCopyMessage({ installationId, agent, sealed }: RescueCopy): Uint8Array {
  return new TextEncoder().encode(["pitrus agent rescue copy v1", installationId, agent, sealed].join("\n"));
}

/** Signs a rescue copy with the very key it holds. */
export function signRescueCopy(copy: RescueCopy, signingKey: SigningKey): Uint8Array {
  return signingKey.sign(rescueCopyMessage(copy));
}

/** Whether a rescue copy was made by who holds the agent's signing key. Says nothing of what the copy holds. */
export function verifyRescueCopy(copy: RescueCopy, verifyingKey: VerifyingKey, signature: Uint8Array): boolean {
  return verifySignature(verifyingKey, rescueCopyMessage(copy), signature);
}

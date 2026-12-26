// The proof that the browser holds the master key, before Pitrus changes its sealed copies (docs/adr/0011): a
// signature by the certification key, derived from the master private key (docs/adr/0009), over a versioned message
// bound to the action, the account, the master key, the installation and a challenge the server gives for this proof
// alone. The server builds the same message (keys.service.ts) and checks it with the certification public key it
// keeps. Belongs to the core, with the message: it moves there once the core is free (step S06 of the v1 plan).

import { deriveCertificationKey, type PrivateKey } from "@pitrus/core";

import { toBase64url, utf8 } from "./encoding.js";

export type PossessionAction = "keep" | "stop_keeping" | "recover";

export interface PossessionContext {
  readonly action: PossessionAction;
  readonly accountId: string;
  readonly masterPublicKey: string;
  readonly installationId: string;
  readonly challenge: string;
}

export function possessionMessage(context: PossessionContext): Uint8Array {
  return utf8(
    [
      "pitrus master key possession v2",
      context.action,
      context.accountId,
      context.masterPublicKey,
      context.installationId,
      context.challenge,
    ].join("\n"),
  );
}

export function proveHolding(
  masterKey: PrivateKey,
  context: PossessionContext,
): { challenge: string; signature: string } {
  const signature = deriveCertificationKey(masterKey).sign(possessionMessage(context));
  return { challenge: context.challenge, signature: toBase64url(signature) };
}

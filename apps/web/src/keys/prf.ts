// The PRF extension of WebAuthn, which gives the browser a secret of the passkey's to seal the account key with
// (docs/adr/0011). Its output never leaves the browser (docs/adr/0007): every answer sent to the server goes through
// withoutPrfOutput first, and the server refuses an answer that still carries one.

import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/browser";

import { PRF_INPUT } from "./sealing.js";

/**
 * The options of navigator.credentials.get, with the PRF input of Pitrus added. Generic, so that it takes the DOM's
 * types as well as those SimpleWebAuthn declares for the same options.
 */
export function withPrfInput<Options extends { publicKey?: object }>(options: Options): Options {
  const publicKey = options.publicKey as PublicKeyCredentialRequestOptions | undefined;
  if (publicKey === undefined) {
    return options;
  }
  const extensions = { ...publicKey.extensions, prf: { eval: { first: PRF_INPUT } } };
  return { ...options, publicKey: { ...publicKey, extensions } };
}

function bytesOf(source: BufferSource): Uint8Array {
  return ArrayBuffer.isView(source)
    ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
    : new Uint8Array(source);
}

type WebAuthnAnswer = AuthenticationResponseJSON | RegistrationResponseJSON;

/**
 * The answer without the outputs of the PRF extension, ready to send to the server, and a copy of the first output,
 * if the authenticator gave one. The outputs in the answer are wiped: the copy is the only one left, which the caller
 * wipes once it has derived its key.
 */
export function takePrfOutput<Answer extends WebAuthnAnswer>(
  answer: Answer,
): { answer: Answer; prfOutput: Uint8Array | undefined } {
  const { prf, ...others } = answer.clientExtensionResults as AuthenticationExtensionsClientOutputs;
  const first = prf?.results?.first;
  const prfOutput = first === undefined ? undefined : Uint8Array.from(bytesOf(first));
  for (const output of [first, prf?.results?.second]) {
    if (output !== undefined) {
      bytesOf(output).fill(0);
    }
  }
  return { answer: { ...answer, clientExtensionResults: others }, prfOutput };
}

/** The answer as it may reach the server: without any output of the PRF extension. */
export function withoutPrfOutput<Answer extends WebAuthnAnswer>(answer: Answer): Answer {
  const { answer: stripped, prfOutput } = takePrfOutput(answer);
  prfOutput?.fill(0);
  return stripped;
}

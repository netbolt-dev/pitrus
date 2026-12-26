import {
  browserSupportsWebAuthn,
  type PublicKeyCredentialCreationOptionsJSON,
  type RegistrationResponseJSON,
  startRegistration,
  WebAuthnError,
} from "@simplewebauthn/browser";

import { ApiFailure } from "./api.js";
import { MasterKeyRefused } from "./keys/master-key-file.js";
import { takePrfOutput, withPrfInput } from "./keys/prf.js";

function failure(error: unknown): ApiFailure {
  if (error instanceof ApiFailure) {
    return error;
  }
  if (error instanceof MasterKeyRefused) {
    return new ApiFailure(error.reason);
  }
  if (error instanceof WebAuthnError && error.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") {
    return new ApiFailure("passkey_exists");
  }
  if (error instanceof WebAuthnError || (error instanceof Error && error.name === "NotAllowedError")) {
    return new ApiFailure("passkey_cancelled");
  }
  return new ApiFailure("unexpected");
}

/** Asks the browser to create a passkey, with options from the server. */
export async function createPasskey(
  options: () => Promise<PublicKeyCredentialCreationOptionsJSON>,
): Promise<RegistrationResponseJSON> {
  const { answer, prfOutput } = takePrfOutput((await createPasskeyWithPrf(options)).answer);
  prfOutput?.fill(0);
  return answer;
}

/**
 * The same, asking the new passkey for its PRF output at once, so that the gesture that creates it also seals the
 * account key. Some passkeys only say then that they have one: `hasPrf` without an output, asked for next. The answer
 * carries the output: takePrfOutput takes it before the answer leaves.
 */
export async function createPasskeyWithPrf(
  options: () => Promise<PublicKeyCredentialCreationOptionsJSON>,
): Promise<{ answer: RegistrationResponseJSON; hasPrf: boolean }> {
  const answer = await runPasskey(async () =>
    startRegistration({ optionsJSON: await options(), overrideCreateOptions: withPrfInput }),
  );
  const { prf } = answer.clientExtensionResults as AuthenticationExtensionsClientOutputs;
  return { answer, hasPrf: prf?.enabled === true };
}

/** Runs a WebAuthn request of the browser, with its failures as the interface's errors. */
export async function runPasskey<T>(request: () => Promise<T>): Promise<T> {
  if (!browserSupportsWebAuthn()) {
    throw new ApiFailure("passkey_unsupported");
  }
  try {
    return await request();
  } catch (error) {
    throw failure(error);
  }
}

/** The error to show for any failure of an action. */
export function errorCode(error: unknown): ApiFailure["code"] {
  return failure(error).code;
}

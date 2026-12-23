import {
  browserSupportsWebAuthn,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  type AuthenticationResponseJSON,
  startAuthentication,
  startRegistration,
  WebAuthnError,
} from "@simplewebauthn/browser";

import { ApiFailure } from "./api.js";
import { MasterKeyRefused } from "./keys/master-key-file.js";

function failure(error: unknown): ApiFailure {
  if (error instanceof ApiFailure) {
    return error;
  }
  if (error instanceof MasterKeyRefused) {
    return new ApiFailure(error.reason);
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
  if (!browserSupportsWebAuthn()) {
    throw new ApiFailure("passkey_unsupported");
  }
  const optionsJSON = await options();
  try {
    return await startRegistration({ optionsJSON });
  } catch (error) {
    throw failure(error);
  }
}

/** Asks the browser for a passkey of Pitrus, with options from the server. */
export async function requestPasskey(
  options: () => Promise<PublicKeyCredentialRequestOptionsJSON>,
): Promise<AuthenticationResponseJSON> {
  if (!browserSupportsWebAuthn()) {
    throw new ApiFailure("passkey_unsupported");
  }
  const optionsJSON = await options();
  try {
    return await startAuthentication({ optionsJSON });
  } catch (error) {
    throw failure(error);
  }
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

import { Inject, Injectable } from "@nestjs/common";
import { PRODUCT_NAME } from "@pitrus/core";
import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type WebAuthnCredential,
} from "@simplewebauthn/server";

import { CONFIG } from "../config.module.js";
import type { Config } from "../config.js";

const TIMEOUT = 5 * 60 * 1000;

export interface NewCredential {
  readonly id: string;
  readonly publicKey: Uint8Array;
  readonly counter: number;
  readonly transports: string[];
}

/**
 * Passkeys, through SimpleWebAuthn: discoverable credentials with user verification, so that signing in asks for no
 * name and the passkey alone authenticates. The origin and the relying party come from the configuration.
 */
@Injectable()
export class WebAuthnService {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  registrationOptions(user: {
    readonly userHandle: string;
    readonly name: string;
    readonly existing: readonly { readonly id: string; readonly transports: string[] }[];
  }): Promise<PublicKeyCredentialCreationOptionsJSON> {
    return generateRegistrationOptions({
      rpName: PRODUCT_NAME,
      rpID: this.config.rpId,
      userName: user.name,
      userDisplayName: user.name,
      userID: Buffer.from(user.userHandle, "base64url"),
      timeout: TIMEOUT,
      attestationType: "none",
      excludeCredentials: user.existing.map((credential) => ({ id: credential.id, transports: credential.transports })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      // Asks the authenticator to enable its PRF, which unlocks the sealed keys in the browser (docs/adr/0011). A
      // security key enables it at registration only. The browser asks for no output here.
      extensions: { prf: {} },
    });
  }

  /** The new credential, or undefined when the response does not hold. */
  async verifyRegistration(response: RegistrationResponseJSON, challenge: string): Promise<NewCredential | undefined> {
    try {
      const result = await verifyRegistrationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.config.origin,
        expectedRPID: this.config.rpId,
        requireUserVerification: true,
      });
      if (!result.verified) {
        return undefined;
      }
      const { credential } = result.registrationInfo;
      return {
        id: credential.id,
        publicKey: credential.publicKey,
        counter: credential.counter,
        transports: credential.transports ?? [],
      };
    } catch {
      return undefined;
    }
  }

  /** Options for any passkey of Pitrus, or for those given: the passkeys of the account that unlocks its keys. */
  authenticationOptions(
    allow?: readonly { readonly id: string; readonly transports: string[] }[],
  ): Promise<PublicKeyCredentialRequestOptionsJSON> {
    return generateAuthenticationOptions({
      rpID: this.config.rpId,
      timeout: TIMEOUT,
      userVerification: "required",
      ...(allow === undefined
        ? {}
        : {
            allowCredentials: allow.map((credential) => ({
              id: credential.id,
              transports: credential.transports,
            })),
          }),
    });
  }

  /** The new signature counter, or undefined when the response does not hold. */
  async verifyAuthentication(
    response: AuthenticationResponseJSON,
    challenge: string,
    credential: WebAuthnCredential,
  ): Promise<number | undefined> {
    try {
      const result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.config.origin,
        expectedRPID: this.config.rpId,
        credential,
        requireUserVerification: true,
      });
      return result.verified ? result.authenticationInfo.newCounter : undefined;
    } catch {
      return undefined;
    }
  }
}

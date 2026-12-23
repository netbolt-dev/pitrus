// Unlocking the keys in the browser (docs/adr/0011): a passkey of the account confirms to the server, which then gives
// the sealed forms; the browser opens the account key with the passkey's PRF output, or with the passphrase, and with
// it the secrets it needs. Nothing that opens them is sent, and what is opened lives as long as one action.

import {
  agentId,
  type InstallationSecretUsage,
  MislabeledSecretError,
  openSecret,
  PrivateKey,
  type PublicKey,
  publicKeyOf,
  sealSecret,
  SigningKey,
} from "@pitrus/core";
import { startAuthentication } from "@simplewebauthn/browser";

import { api, ApiFailure, type NewCopy, type PasskeyInfo, type UnlockMaterial } from "../api.js";
import { runPasskey } from "../passkeys.js";
import { state } from "../session.js";
import { randomBytes, toBase64url, utf8 } from "./encoding.js";
import { MasterKeyRefused } from "./master-key-file.js";
import { askPassphrase, closePassphrasePrompt } from "./passphrase-prompt.js";
import { takePrfOutput, withPrfInput } from "./prf.js";
import { open, type Opener, type SealContext, seal, WrongOpenerError } from "./sealing.js";

/** The installation and the account of the session, which every sealed form is bound to. */
export function keyContext(): { installationId: string; accountId: string } {
  const installation = state.installation;
  if (installation === undefined) {
    throw new ApiFailure("not_signed_in");
  }
  return { installationId: installation.installationId, accountId: installation.accountId };
}

/** The context of the copy of the account key for a passkey, or for the passphrase. */
export function copyContext(protectorId: string): SealContext {
  return { ...keyContext(), protectorId };
}

/** The label of a secret of this installation. */
export function secretLabel(usage: InstallationSecretUsage) {
  return { installationId: keyContext().installationId, usage };
}

/** The label of the signing key of an agent of this installation (docs/adr/0027). */
export function signingKeyLabel(agent: string) {
  return { installationId: keyContext().installationId, usage: "agent-signing-key" as const, agent: agentId(agent) };
}

/** How many passphrases a person may try in one unlock before it stops. */
const PASSPHRASE_ATTEMPTS = 5;

/**
 * The keys of one action, once unlocked: the account's private key, and the sealed secrets it opens. Hold it for the
 * action only, in a local variable, never in Vue's state.
 */
export class UnlockedKeys {
  readonly #accountKey: PrivateKey;
  readonly #material: UnlockMaterial;

  constructor(accountKey: PrivateKey, material: UnlockMaterial) {
    this.#accountKey = accountKey;
    this.#material = material;
  }

  /** The passkey that confirmed the unlock. */
  get credentialId(): string {
    return this.#material.credentialId;
  }

  /** The confirmation the unlock gave, for one change of the keys. */
  get confirmation(): string {
    return this.#material.confirmation;
  }

  /** Seals the account key again, for another passkey (its credential ID) or a new passphrase (`passphrase`). */
  async sealAccountKey(opener: Opener, protectorId: string): Promise<NewCopy["sealed"]> {
    const text = utf8(this.#accountKey.reveal());
    try {
      return await seal(text, opener, copyContext(protectorId));
    } finally {
      text.fill(0);
    }
  }

  /**
   * The master private key Pitrus keeps sealed for this administrator, checked against the installation's public key;
   * undefined if Pitrus does not keep it for them.
   */
  async masterKey(expected: PublicKey): Promise<PrivateKey | undefined> {
    if (this.#material.masterKey === null) {
      return undefined;
    }
    const key = PrivateKey.parse(
      await openSecret(this.#material.masterKey, this.#accountKey, secretLabel("master-key")).catch(refuseMislabeled),
    );
    if ((await publicKeyOf(key)) !== expected) {
      throw new MasterKeyRefused("wrong_master_key");
    }
    return key;
  }

  /**
   * The platform API key sealed for this administrator, if any. Never an age private key: the browser would hand it
   * to the server.
   */
  async platformKey(): Promise<string | undefined> {
    if (this.#material.platformKey === null) {
      return undefined;
    }
    const key = await openSecret(this.#material.platformKey, this.#accountKey, secretLabel("platform-key")).catch(
      refuseMislabeled,
    );
    if (/^AGE-SECRET-KEY-/iu.test(key)) {
      throw new ApiFailure("wrong_secret");
    }
    return key;
  }

  /** The signing key of an agent sealed for this administrator, if they hold it. */
  async signingKey(agent: string): Promise<SigningKey | undefined> {
    const sealed = this.#material.signingKeys[agent];
    if (sealed === undefined) {
      return undefined;
    }
    return SigningKey.parse(await openSecret(sealed, this.#accountKey, signingKeyLabel(agent)).catch(refuseMislabeled));
  }

  /** Every signing key this administrator holds, sealed again for another account key. */
  async sealSigningKeysFor(recipient: PublicKey): Promise<Record<string, string>> {
    const sealed: Record<string, string> = {};
    for (const agent of Object.keys(this.#material.signingKeys)) {
      const key = await this.signingKey(agent);
      if (key !== undefined) {
        sealed[agent] = await sealSecret(key.toText().reveal(), recipient, signingKeyLabel(agent));
      }
    }
    return sealed;
  }
}

/** The signing key of an agent this administrator holds, checked against the agent's verifying key. */
export async function openSigningKey(keys: UnlockedKeys, agent: string, verifyingKey: string): Promise<SigningKey> {
  const key = await keys.signingKey(agent);
  if (key?.verifyingKey !== verifyingKey) {
    throw new ApiFailure(key === undefined ? "signing_key_needed" : "wrong_secret");
  }
  return key;
}

function refuseMislabeled(failure: unknown): never {
  throw failure instanceof MislabeledSecretError ? new ApiFailure("wrong_secret") : failure;
}

/** A passkey's answer to the unlock options, without its PRF output, which comes apart. */
async function askPasskey() {
  const optionsJSON = await api.unlockOptions();
  const raw = await runPasskey(() => startAuthentication({ optionsJSON, overrideGetOptions: withPrfInput }));
  return takePrfOutput(raw);
}

/** A fresh confirmation by a passkey of the account, and that passkey's PRF output if it has one here. */
export interface Confirmation {
  readonly confirmation: string;
  readonly credentialId: string;
  readonly prfOutput: Uint8Array | undefined;
}

/**
 * Asks a passkey of the account to confirm a change: the server checks its answer and gives a token for one change.
 * The PRF output, if any, stays here; the caller wipes it.
 */
export async function confirmWithPasskey(): Promise<Confirmation> {
  const { answer, prfOutput } = await askPasskey();
  try {
    const { confirmation, credentialId } = await api.confirm(answer);
    return { confirmation, credentialId, prfOutput };
  } catch (failure) {
    prfOutput?.fill(0);
    throw failure;
  }
}

/** A token for one change, when the PRF output is not needed. */
export async function confirmation(): Promise<string> {
  const confirmed = await confirmWithPasskey();
  confirmed.prfOutput?.fill(0);
  return confirmed.confirmation;
}

async function openWithPassphrase(copy: NewCopy["sealed"]): Promise<Uint8Array> {
  let error: "wrong_passphrase" | undefined;
  for (let attempt = 0; attempt < PASSPHRASE_ATTEMPTS; attempt++) {
    const passphrase = await askPassphrase(error);
    try {
      return await open(copy, { passphrase }, copyContext("passphrase"));
    } catch (failure) {
      if (!(failure instanceof WrongOpenerError)) {
        throw failure;
      }
      error = "wrong_passphrase";
    }
  }
  throw new ApiFailure("wrong_passphrase");
}

/**
 * Unlocks the keys: a passkey of the account confirms, then its PRF output opens the account key, or else the
 * passphrase does, asked in the dialog.
 *
 * @throws {ApiFailure} `cannot_unlock` if neither opens it, `unlock_cancelled` if the person closes the dialog.
 */
export async function unlockKeys(): Promise<UnlockedKeys> {
  const { answer, prfOutput } = await askPasskey();
  try {
    const material = await api.unlockVerify(answer);
    let bytes: Uint8Array | undefined;
    if (prfOutput !== undefined && material.passkeyCopy !== null) {
      const context = copyContext(material.credentialId);
      bytes = await open(material.passkeyCopy, { prfOutput }, context).catch((failure: unknown) => {
        if (failure instanceof WrongOpenerError) {
          return undefined;
        }
        throw failure;
      });
    }
    try {
      if (bytes === undefined && material.passphraseCopy !== null) {
        bytes = await openWithPassphrase(material.passphraseCopy);
      }
    } finally {
      closePassphrasePrompt();
    }
    if (bytes === undefined) {
      throw new ApiFailure("cannot_unlock");
    }
    const text = new TextDecoder().decode(bytes);
    bytes.fill(0);
    const key = PrivateKey.parse(text);
    if ((await publicKeyOf(key)) !== material.publicKey) {
      throw new ApiFailure("cannot_unlock");
    }
    return new UnlockedKeys(key, material);
  } finally {
    prfOutput?.fill(0);
  }
}

/**
 * Asks a passkey of the account for its PRF output alone, to seal the account key for it. No server checks this
 * answer, so its challenge is made here; the passkeys are those given, in the relying party of the installation.
 *
 * @returns The passkey that answered, and its output if it has a PRF there.
 */
export async function evaluatePrf(
  rpId: string,
  passkeys: readonly Pick<PasskeyInfo, "id" | "transports">[],
): Promise<{ credentialId: string; prfOutput: Uint8Array | undefined }> {
  const raw = await runPasskey(() =>
    startAuthentication({
      optionsJSON: {
        challenge: toBase64url(randomBytes(32)),
        rpId,
        allowCredentials: passkeys.map((passkey) => ({
          id: passkey.id,
          type: "public-key" as const,
          transports: passkey.transports as AuthenticatorTransport[],
        })),
        userVerification: "required",
        timeout: 5 * 60 * 1000,
      },
      overrideGetOptions: withPrfInput,
    }),
  );
  const { answer, prfOutput } = takePrfOutput(raw);
  return { credentialId: answer.id, prfOutput };
}

/**
 * Replaces an account key that cannot be opened any more: a passkey confirms to the server; the new key is sealed with
 * its PRF output if it gives one, or else with the passphrase given.
 */
export async function resetAccountKey(
  generate: () => Promise<{ publicKey: PublicKey; privateKey: PrivateKey }>,
  passphrase: () => string | undefined,
): Promise<void> {
  const confirmed = await confirmWithPasskey();
  const { prfOutput } = confirmed;
  const pair = await generate();
  const text = utf8(pair.privateKey.reveal());
  try {
    let copy: NewCopy;
    if (prfOutput !== undefined) {
      const sealed = await seal(text, { prfOutput }, copyContext(confirmed.credentialId));
      copy = { method: "passkey", credentialId: confirmed.credentialId, sealed };
    } else {
      const typed = passphrase();
      if (typed === undefined) {
        throw new ApiFailure("prf_unavailable");
      }
      copy = { method: "passphrase", sealed: await seal(text, { passphrase: typed }, copyContext("passphrase")) };
    }
    await api.resetAccountKey(pair.publicKey, copy, confirmed.confirmation);
  } finally {
    text.fill(0);
    prfOutput?.fill(0);
  }
}

// Sealing an account's private key with what an administrator holds: a passkey's PRF output, or a passphrase
// (docs/adr/0011-seal-the-keys-in-the-browser-with-an-account-key.md). Runs in the browser only: neither the PRF
// output, nor the passphrase, nor anything derived from them leaves it. Pure functions, which belong to the core:
// they move there once the core is free (step S06 of the v1 plan).
//
// A sealed copy is AES-256-GCM, under a key derived:
// - from a PRF output, by HKDF-SHA-256 with a random salt of 32 bytes and the info SEALING_LABEL;
// - from a passphrase, by Argon2id (RFC 9106) with a random salt of 16 bytes, then HKDF-SHA-256 as above. The password
//   of an account is such a passphrase (docs/adr/0057).
// Its header (format, version, derivation and its parameters, cipher and nonce) and its context (the installation,
// the account, the passkey or the passphrase it is for, and its use) are the additional data of the AEAD, so that a
// change of any parameter, or a copy moved to another account or another passkey, fails the opening as a wrong key
// would. A symmetric key of 256 bits keeps the post-quantum resistance of the hybrid keys it protects.

import { argon2idAsync } from "@noble/hashes/argon2.js";
import { PASSWORD_COSTS } from "@pitrus/core";

import { fromBase64url, randomBytes, toBase64url, utf8 } from "./encoding.js";

/**
 * The input of the PRF extension, the same for every passkey and every installation: the authenticator mixes it with
 * a secret of its own for this credential, so the output differs per passkey anyway. Versioned with the format.
 */
export const PRF_INPUT = utf8("pitrus key sealing v1");

/** The HKDF info of the sealing key: versioned, and naming what it seals. */
export const SEALING_LABEL = "pitrus account key sealing v1";

/**
 * The costs of Argon2id: the second recommended option of RFC 9106 (section 4), 3 passes over 64 MiB with 4 lanes.
 * Measured at about 0.4 s in Node.js on an Apple M1 Pro; a phone takes a few seconds, once per unlocking. In
 * JavaScript the lanes run one after the other: p = 4 adds no speed, only the memory and the passes count.
 */
export const ARGON2ID = PASSWORD_COSTS;

export interface Argon2Costs {
  readonly t: number;
  readonly m: number;
  readonly p: number;
}

/** What a copy is bound to: the installation, the account, and the passkey (its credential ID) or `passphrase`. */
export interface SealContext {
  readonly installationId: string;
  readonly accountId: string;
  readonly protectorId: string;
}

/** The shortest passphrase accepted, in characters. */
export const PASSPHRASE_MIN_LENGTH = 12;

export interface Argon2Kdf extends Argon2Costs {
  readonly name: "argon2id";
  readonly salt: string;
}

export interface SealedCopy {
  readonly format: "pitrus-sealed-key";
  readonly version: 1;
  readonly kdf: { readonly name: "prf-hkdf-sha256"; readonly salt: string } | Argon2Kdf;
  readonly cipher: { readonly name: "aes-256-gcm"; readonly nonce: string };
  readonly ciphertext: string;
}

/** What Argon2id made of a passphrase: enough for its sealing key and its password key (password.ts), in one run. */
export interface Stretched {
  readonly kdf: Argon2Kdf;
  /** The 32 bytes, to wipe once used. */
  readonly root: Uint8Array;
}

/** What opens a sealed copy. */
export type Opener =
  { readonly prfOutput: Uint8Array } | { readonly passphrase: string } | { readonly stretched: Stretched };

/** The copy does not open with what was given: a wrong passphrase, another passkey, or a damaged copy. */
export class WrongOpenerError extends Error {
  constructor() {
    super("The sealed copy does not open with this passkey or passphrase.");
  }
}

/** The passphrase as Argon2id reads it: the same characters typed on any device give the same bytes. */
function passphraseBytes(passphrase: string): Uint8Array {
  return utf8(passphrase.normalize("NFKC"));
}

export function isLongEnough(passphrase: string): boolean {
  let characters = 0;
  for (const _character of passphrase.normalize("NFKC")) {
    characters += 1;
  }
  return characters >= PASSPHRASE_MIN_LENGTH;
}

/** The additional data of the AEAD: the header, then the context and the use, in a fixed order. */
function additionalData(copy: Omit<SealedCopy, "ciphertext">, context: SealContext): Uint8Array<ArrayBuffer> {
  const kdf =
    copy.kdf.name === "argon2id"
      ? [copy.kdf.name, copy.kdf.salt, String(copy.kdf.t), String(copy.kdf.m), String(copy.kdf.p)]
      : [copy.kdf.name, copy.kdf.salt];
  return utf8(
    [
      copy.format,
      String(copy.version),
      ...kdf,
      copy.cipher.name,
      copy.cipher.nonce,
      "account-key",
      context.installationId,
      context.accountId,
      context.protectorId,
    ].join("\n"),
  );
}

/** The AES key, through Web Crypto: once derived, its bytes are out of reach of the page's script. */
async function sealingKey(inputKeyMaterial: Uint8Array, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", Uint8Array.from(inputKeyMaterial), "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: utf8(SEALING_LABEL) },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Runs Argon2id over a passphrase: with the salt and the costs of a copy, or with new ones. */
export async function stretchPassphrase(passphrase: string, given: Argon2Costs | Argon2Kdf): Promise<Stretched> {
  const { t, m, p } = given;
  const kdf: Argon2Kdf = {
    name: "argon2id",
    salt: "salt" in given ? given.salt : toBase64url(randomBytes(16)),
    t,
    m,
    p,
  };
  const password = passphraseBytes(passphrase);
  try {
    return { kdf, root: await argon2idAsync(password, fromBase64url(kdf.salt), { t, m, p, dkLen: 32 }) };
  } finally {
    password.fill(0);
  }
}

async function keyFor(kdf: SealedCopy["kdf"], opener: Opener): Promise<CryptoKey> {
  const salt = fromBase64url(kdf.salt);
  if (kdf.name === "prf-hkdf-sha256") {
    if (!("prfOutput" in opener)) {
      throw new WrongOpenerError();
    }
    return sealingKey(opener.prfOutput, salt);
  }
  if ("stretched" in opener) {
    const { kdf: made, root } = opener.stretched;
    if (made.salt !== kdf.salt || made.t !== kdf.t || made.m !== kdf.m || made.p !== kdf.p) {
      throw new WrongOpenerError();
    }
    return sealingKey(root, salt);
  }
  if (!("passphrase" in opener)) {
    throw new WrongOpenerError();
  }
  const { root } = await stretchPassphrase(opener.passphrase, kdf);
  try {
    return await sealingKey(root, salt);
  } finally {
    root.fill(0);
  }
}

/**
 * Seals an account private key with a PRF output or a passphrase, for one context. The costs of Argon2id are those of
 * {@link ARGON2ID} but in tests.
 */
export async function seal(
  secret: Uint8Array,
  opener: Opener,
  context: SealContext,
  costs: Argon2Costs = ARGON2ID,
): Promise<SealedCopy> {
  const kdf: SealedCopy["kdf"] =
    "prfOutput" in opener
      ? { name: "prf-hkdf-sha256", salt: toBase64url(randomBytes(32)) }
      : "stretched" in opener
        ? opener.stretched.kdf
        : { name: "argon2id", salt: toBase64url(randomBytes(16)), t: costs.t, m: costs.m, p: costs.p };
  const head = {
    format: "pitrus-sealed-key",
    version: 1,
    kdf,
    cipher: { name: "aes-256-gcm", nonce: toBase64url(randomBytes(12)) },
  } as const;
  const key = await keyFor(kdf, opener);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: fromBase64url(head.cipher.nonce), additionalData: additionalData(head, context) },
    key,
    Uint8Array.from(secret),
  );
  return { ...head, ciphertext: toBase64url(new Uint8Array(ciphertext)) };
}

/**
 * Opens a sealed copy, for the context it was sealed for. The caller wipes the bytes it gets once it has read them.
 *
 * @throws {WrongOpenerError} If the copy does not open with what was given, or was sealed for another context.
 */
export async function open(copy: SealedCopy, opener: Opener, context: SealContext): Promise<Uint8Array> {
  // What the server sends may be of a later format, whatever the type says.
  const read: { format: unknown; version: unknown; cipher: { name: unknown } } = copy;
  if (read.format !== "pitrus-sealed-key" || read.version !== 1 || read.cipher.name !== "aes-256-gcm") {
    throw new WrongOpenerError();
  }
  const key = await keyFor(copy.kdf, opener);
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64url(copy.cipher.nonce), additionalData: additionalData(copy, context) },
      key,
      fromBase64url(copy.ciphertext),
    );
    return new Uint8Array(plaintext);
  } catch {
    throw new WrongOpenerError();
  }
}

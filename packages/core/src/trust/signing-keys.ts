// Ed25519 keys that sign the documents of the repository: the certification key, derived from the master key, and the
// signing key of each agent (docs/adr/0009-certify-agents-with-a-key-derived-from-the-master-key.md). Signatures are
// made and checked with @noble/curves, in plain JavaScript, so that Node.js and browsers accept and refuse the same
// signatures.

import { ed25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bech32 } from "@scure/base";

import { Secret } from "../seams/values.js";

// Bech32 text, as age writes its keys (BIP 173, with no length limit): a public key in lower case, a private key in
// upper case, so that the two are never mistaken for one another.
const VERIFYING_KEY_PREFIX = "pitrus-sign-pub";
const SIGNING_KEY_PREFIX = "pitrus-sign-secret-";
const KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;

/** Decodes the Bech32 text of a key, checksum included. Never throws: the errors of the decoder quote the text. */
function decodeKey(text: string, prefix: string): Uint8Array | undefined {
  try {
    const decoded = bech32.decodeUnsafe(text, false);
    if (decoded?.prefix !== prefix) {
      return undefined;
    }
    const bytes = bech32.fromWords(decoded.words);
    return bytes.length === KEY_BYTES ? bytes : undefined;
  } catch {
    return undefined;
  }
}

declare const verifyingKeyBrand: unique symbol;

/**
 * The public half of a signing key, which checks signatures: `pitrus-sign-pub1...`. Safe to show and to store. The
 * certification public key and the agents' public keys are verifying keys.
 */
export type VerifyingKey = string & { readonly [verifyingKeyBrand]: true };

/**
 * Reads a verifying key from its text.
 *
 * @throws If the text is not a verifying key, checksum, length and point on the curve included: a point in a
 *   non-canonical encoding or of small order is refused. The message quotes no part of the text.
 */
export function parseVerifyingKey(text: string): VerifyingKey {
  const bytes = text === text.toLowerCase() ? decodeKey(text, VERIFYING_KEY_PREFIX) : undefined;
  if (bytes === undefined || !isStrictPublicKey(bytes)) {
    throw new Error(`Not a verifying key: expected the text ${VERIFYING_KEY_PREFIX}1...`);
  }
  return text as VerifyingKey;
}

// A point in its canonical encoding (strict RFC 8032 decoding, not ZIP-215) and not of small order: the keys strict
// verification accepts, so that a key that reads never fails every signature.
function isStrictPublicKey(bytes: Uint8Array): boolean {
  try {
    return !ed25519.Point.fromBytes(bytes, false).isSmallOrder();
  } catch {
    return false;
  }
}

function verifyingKeyText(bytes: Uint8Array): VerifyingKey {
  return bech32.encode(VERIFYING_KEY_PREFIX, bech32.toWords(bytes), false) as VerifyingKey;
}

function verifyingKeyBytes(key: VerifyingKey): Uint8Array {
  const bytes = decodeKey(key, VERIFYING_KEY_PREFIX);
  if (bytes === undefined) {
    // A VerifyingKey comes from parseVerifyingKey or from a signing key, so this happens only outside TypeScript.
    throw new Error("Not a verifying key.");
  }
  return bytes;
}

/**
 * Whether a signature of a message was made by the private half of a verifying key. Strict RFC 8032 verification:
 * a signature or a key in a non-canonical encoding is refused, so that a signed document has one valid signature per
 * key.
 */
export function verifySignature(key: VerifyingKey, message: Uint8Array, signature: Uint8Array): boolean {
  if (signature.length !== SIGNATURE_BYTES) {
    return false;
  }
  try {
    // Strict mode refuses a key of small order on its own, besides non-canonical encodings.
    return ed25519.verify(signature, message, verifyingKeyBytes(key), { zip215: false });
  } catch {
    return false;
  }
}

const REDACTED = "[signing key]";

/**
 * The private half of an Ed25519 key, which signs: the certification key, or the signing key of an agent.
 *
 * Like a {@link PrivateKey}, it never shows its secret: converting it to a string or to JSON, or inspecting it, gives
 * a placeholder. {@link SigningKey.toText} gives its text, as a {@link Secret}, for the settings of an agent.
 */
export class SigningKey {
  readonly #seed: Uint8Array;
  readonly #verifyingKey: VerifyingKey;

  private constructor(seed: Uint8Array) {
    this.#seed = Uint8Array.from(seed);
    this.#verifyingKey = verifyingKeyText(ed25519.getPublicKey(this.#seed));
  }

  /** Creates a new signing key from the random source of the platform. */
  static generate(): SigningKey {
    return new SigningKey(ed25519.utils.randomSecretKey());
  }

  /**
   * The signing key whose RFC 8032 secret key is these 32 bytes. For derivations: a key that is not derived is
   * generated.
   */
  static fromSeed(seed: Uint8Array): SigningKey {
    if (seed.length !== KEY_BYTES) {
      throw new Error(`A signing key is made from ${String(KEY_BYTES)} bytes.`);
    }
    return new SigningKey(seed);
  }

  /**
   * Reads a signing key from the text {@link SigningKey.toText} gives, as an agent reads it from its settings.
   *
   * @throws If the text is not a signing key, checksum and length included. The message quotes no part of the text.
   */
  static parse(text: string | Secret): SigningKey {
    const revealed = typeof text === "string" ? text : text.reveal();
    const bytes =
      revealed === revealed.toUpperCase() ? decodeKey(revealed, SIGNING_KEY_PREFIX.toLowerCase()) : undefined;
    if (bytes === undefined) {
      throw new Error(`Not a signing key: expected the text ${SIGNING_KEY_PREFIX.toUpperCase()}1...`);
    }
    return new SigningKey(bytes);
  }

  /** The public half, which checks the signatures of this key. */
  get verifyingKey(): VerifyingKey {
    return this.#verifyingKey;
  }

  /** Signs a message. Ed25519 signatures are deterministic: the same key signs the same message the same way. */
  sign(message: Uint8Array): Uint8Array {
    return ed25519.sign(message, this.#seed);
  }

  /**
   * Derives a secret that belongs to whoever holds this key: HKDF-SHA-256 (RFC 5869) of its 32-byte secret key, with
   * no salt and this label as info. A label names one use and its version, so that two uses never share a secret.
   */
  deriveSecret(label: string, length = 32): Uint8Array {
    return hkdf(sha256, this.#seed, undefined, new TextEncoder().encode(label), length);
  }

  /** The key's text, `PITRUS-SIGN-SECRET-1...`, for the settings of an agent. Never log it. */
  toText(): Secret {
    return Secret.of(bech32.encode(SIGNING_KEY_PREFIX.toLowerCase(), bech32.toWords(this.#seed), false).toUpperCase());
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  // Node.js calls this method to show the key in console.log and util.inspect; browsers ignore it.
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `SigningKey ${REDACTED}`;
  }
}

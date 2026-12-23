// The keys that backups are encrypted with: hybrid post-quantum key pairs (ML-KEM-768 and X25519), in the text
// encoding of age (docs/adr/0002-encrypt-streams-with-the-age-library.md). Only hybrid keys are accepted, so that
// nothing can be encrypted, by mistake or by a forged setting, for a key that a quantum computer could break.

import { bech32 } from "@scure/base";

// Bech32 text, as age writes its keys: a prefix, the separator 1, then the data characters (BIP 173). Public keys
// are written in lower case, private keys in upper case.
const BECH32_DATA = "[02-9ac-hj-np-z]";
const PUBLIC_KEY_PATTERN = new RegExp(`^age1pq1${BECH32_DATA}+$`, "u");
const PRIVATE_KEY_PATTERN = new RegExp(`^AGE-SECRET-KEY-PQ-1${BECH32_DATA.toUpperCase()}+$`, "u");
// What the keys hold once decoded: an ML-KEM-768 encapsulation key and an X25519 public key; a seed of 32 bytes.
const PUBLIC_KEY_BYTES = 1216;
const PRIVATE_KEY_BYTES = 32;

/**
 * Decodes the Bech32 text of a key, checksum included, and tells whether it holds the given number of bytes under
 * the given prefix. Never throws: the errors of the decoder quote the text, which may be a private key.
 */
function holds(text: string, prefix: string, length: number): boolean {
  try {
    // No length limit: hybrid public keys are far longer than the 90 characters of BIP 173.
    const decoded = bech32.decodeUnsafe(text, false);
    return decoded?.prefix === prefix && bech32.fromWords(decoded.words).length === length;
  } catch {
    return false;
  }
}

declare const publicKeyBrand: unique symbol;

/** The public half of a hybrid key pair, which encrypts: `age1pq1...`. Safe to show and to store. */
export type PublicKey = string & { readonly [publicKeyBrand]: true };

/**
 * Reads a public key from its text.
 *
 * @throws If the text is not a hybrid post-quantum public key, checksum and length included. The message quotes no
 *   part of the text.
 */
export function parsePublicKey(text: string): PublicKey {
  if (!PUBLIC_KEY_PATTERN.test(text) || !holds(text, "age1pq", PUBLIC_KEY_BYTES)) {
    throw new Error("Not a hybrid post-quantum public key: expected the text age1pq1...");
  }
  return text as PublicKey;
}

const REDACTED = "[private key]";

/**
 * The private half of a hybrid key pair, which decrypts: `AGE-SECRET-KEY-PQ-1...`.
 *
 * Its text is hidden from logs, errors and test snapshots: converting the key to a string or to JSON, or inspecting
 * it, gives a placeholder. {@link PrivateKey.reveal} gives the text to the few places that must hold or pass it.
 */
export class PrivateKey {
  readonly #text: string;

  private constructor(text: string) {
    this.#text = text;
  }

  /**
   * Reads a private key from its text.
   *
   * @throws If the text is not a hybrid post-quantum private key, checksum and length included. The message quotes no
   *   part of the text.
   */
  static parse(text: string): PrivateKey {
    if (!PRIVATE_KEY_PATTERN.test(text) || !holds(text, "age-secret-key-pq-", PRIVATE_KEY_BYTES)) {
      throw new Error("Not a hybrid post-quantum private key: expected the text AGE-SECRET-KEY-PQ-1...");
    }
    return new PrivateKey(text);
  }

  /** The key's text. Never log it: pass it only to what seals, decrypts or hands over the key. */
  reveal(): string {
    return this.#text;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  // Node.js calls this method to show the key in console.log and util.inspect; browsers ignore it.
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `PrivateKey ${REDACTED}`;
  }
}

/**
 * The 32 bytes a private key's text encodes: the seed from which age expands the ML-KEM and X25519 keys, and from
 * which the certification key is derived (docs/adr/0009-certify-agents-with-a-key-derived-from-the-master-key.md).
 * For the core's own derivations only: never log, store or send the result.
 */
export function privateKeySeed(key: PrivateKey): Uint8Array {
  const decoded = bech32.decodeUnsafe(key.reveal(), false);
  if (decoded === undefined) {
    // PrivateKey.parse decoded the text already, so this does not happen.
    throw new Error("Not a hybrid post-quantum private key.");
  }
  return bech32.fromWords(decoded.words);
}

/** A hybrid post-quantum key pair. */
export interface KeyPair {
  readonly publicKey: PublicKey;
  readonly privateKey: PrivateKey;
}

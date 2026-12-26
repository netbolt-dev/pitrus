// The sealed forms the browser sends, checked for their shape only: the server cannot open them, and never tries
// (docs/adr/0011-seal-the-keys-in-the-browser-with-an-account-key.md). What the server can check, it does, so that
// a bug of the interface or a forged request does not store something that no browser could open, or that would not
// keep the post-quantum resistance.
import { z } from "zod";

const base64url = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/u);

/** The derivation of the key that seals a copy: from a passkey's PRF output, or from a passphrase. */
const derivation = z.discriminatedUnion("name", [
  z.strictObject({
    name: z.literal("prf-hkdf-sha256"),
    /** The HKDF salt, 32 random bytes. */
    salt: base64url(43, 43),
  }),
  z.strictObject({
    name: z.literal("argon2id"),
    salt: base64url(22, 43),
    // The costs are the browser's choice, within bounds that keep a copy both safe and openable.
    t: z.number().int().min(2).max(16),
    m: z
      .number()
      .int()
      .min(19 * 1024)
      .max(1024 * 1024),
    p: z.number().int().min(1).max(8),
  }),
]);

/**
 * A sealed copy of an account's private key: AES-256-GCM under a key derived from a PRF output or a passphrase. The
 * text format is the JSON of this object; `version` changes with any change of its meaning.
 */
export const sealedCopy = z.strictObject({
  format: z.literal("pitrus-sealed-key"),
  version: z.literal(1),
  kdf: derivation,
  cipher: z.strictObject({ name: z.literal("aes-256-gcm"), nonce: base64url(16, 16) }),
  // An age private key of 90 characters or so, and the tag of 16 bytes.
  ciphertext: base64url(22, 512),
});

export type SealedCopy = z.infer<typeof sealedCopy>;

/** The type of the recipient stanza of age's hybrid post-quantum keys (ML-KEM-768 and X25519). */
const HYBRID_STANZA = "mlkem768x25519";
const AGE_INTRO = "age-encryption.org/v1\n";

/**
 * Whether bytes are an age file whose every recipient is a hybrid post-quantum key: a secret sealed to an account key
 * must not be openable by an X25519 key alone. Reads the header only, which is plain text.
 */
export function isHybridAgeFile(bytes: Uint8Array): boolean {
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 16 * 1024));
  if (!head.startsWith(AGE_INTRO)) {
    return false;
  }
  const end = head.indexOf("\n--- ");
  if (end === -1) {
    return false;
  }
  const stanzas = head
    .slice(AGE_INTRO.length, end)
    .split("\n")
    .filter((line) => line.startsWith("-> "))
    .map((line) => line.split(" ")[1]);
  return stanzas.length > 0 && stanzas.every((type) => type === HYBRID_STANZA);
}

/**
 * A secret sealed to an account key: an age file in base64url, for one hybrid recipient. The master private key and
 * a platform API key are short: 8 KiB leave room for the header of a few recipients.
 */
export const sealedSecret = base64url(64, 8192).refine((text) => isHybridAgeFile(Buffer.from(text, "base64url")), {
  error: "not an age file for hybrid keys",
});

/** The rescue copy of an agent's signing key, sealed to the master key and signed by the key it holds (docs/adr/0057). */
export const rescueCopy = z.strictObject({ sealed: sealedSecret, signature: base64url(86, 86) });

export type SignedRescueCopy = z.infer<typeof rescueCopy>;

/** An account identifier, as the tool data keeps them. */
export const accountId = z.string().min(1).max(64);

/** Sealed copies of one secret, by account. */
export const sealedSecretsByAccount = z
  .record(accountId, sealedSecret)
  .refine((copies) => Object.keys(copies).length <= 100, { error: "too many copies" });

// Signing in with a password that never leaves the browser (docs/adr/0057). One run of Argon2id over the password gives
// 32 bytes, from which the browser derives the key that opens the sealed copy of the account key, and the password key:
// an Ed25519 key that answers a challenge of the server. The server keeps the salt, the costs and the verifying key.

/**
 * The costs of Argon2id: the second recommended option of RFC 9106 (section 4), 3 passes over 64 MiB with 4 lanes. The
 * server refuses to keep a password under lower ones, and the browser to answer with them: a signature made under low
 * costs would let whoever sees it guess the password sooner.
 */
export const PASSWORD_COSTS = { t: 3, m: 64 * 1024, p: 4 } as const;

/** The highest costs a browser accepts to compute, so that a server cannot freeze it. */
export const PASSWORD_COST_LIMITS = { t: 16, m: 1024 * 1024, p: 8 } as const;

/** The HKDF info of the seed of the password key: versioned, and naming what it does. */
export const PASSWORD_KEY_LABEL = "pitrus password sign-in v1";

/** What an answer serves for: an answer to a sign-in never confirms a change, nor the other way round. */
export type PasswordUse = "sign-in" | "confirmation";

export interface PasswordChallenge {
  readonly use: PasswordUse;
  /** The origin of the page, as the browser knows it: an answer given to another site is refused here. */
  readonly origin: string;
  readonly installationId: string;
  /** The challenge the server gave for this answer, used once. */
  readonly challenge: string;
}

/** The message the password key signs. */
export function passwordMessage(asked: PasswordChallenge): Uint8Array {
  return new TextEncoder().encode(
    ["pitrus password proof v1", asked.use, asked.origin, asked.installationId, asked.challenge].join("\n"),
  );
}

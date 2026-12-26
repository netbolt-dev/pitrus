// Signing in with a password that never leaves the browser (docs/adr/0057). One run of Argon2id gives the bytes that
// open the sealed copy of the account key (sealing.ts), and the password key: an Ed25519 key that signs a challenge of
// the server, which keeps only what checks it.

import {
  PASSWORD_COST_LIMITS,
  PASSWORD_COSTS,
  PASSWORD_KEY_LABEL,
  passwordMessage,
  type PasswordUse,
  SigningKey,
} from "@pitrus/core";

import { ApiFailure, type NewPassword, type PasswordOptions } from "../api.js";
import { fromBase64url, toBase64url, utf8 } from "./encoding.js";
import {
  type Argon2Costs,
  type Argon2Kdf,
  type SealContext,
  seal,
  type SealedCopy,
  stretchPassphrase,
  type Stretched,
} from "./sealing.js";

/** The key that answers for a password. */
async function passwordKey({ kdf, root }: Stretched): Promise<SigningKey> {
  const material = await crypto.subtle.importKey("raw", Uint8Array.from(root), "HKDF", false, ["deriveBits"]);
  const seed = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: fromBase64url(kdf.salt), info: utf8(PASSWORD_KEY_LABEL) },
      material,
      256,
    ),
  );
  try {
    return SigningKey.fromSeed(seed);
  } finally {
    seed.fill(0);
  }
}

/**
 * Refuses the costs a server may ask in order to guess the password sooner, or to freeze the browser: a signature made
 * under lower costs would let whoever reads it try passwords faster.
 */
function checkCosts(kdf: Argon2Kdf): void {
  // What the server sends may be anything, whatever the type says.
  const { name }: { name: unknown } = kdf;
  const fair = (["t", "m", "p"] as const).every(
    (cost) => kdf[cost] >= PASSWORD_COSTS[cost] && kdf[cost] <= PASSWORD_COST_LIMITS[cost],
  );
  if (name !== "argon2id" || !fair) {
    throw new ApiFailure("password_costs_refused");
  }
}

/** A password answered with: the signature to send, and what opens the sealed copy, to wipe once used. */
export interface PasswordAnswer {
  readonly signature: string;
  readonly stretched: Stretched;
}

/**
 * Answers a challenge of the server with the password. The page's own origin goes into what is signed: an answer given
 * to another site is worth nothing here.
 */
export async function answerWithPassword(
  password: string,
  use: PasswordUse,
  options: PasswordOptions,
): Promise<PasswordAnswer> {
  checkCosts(options.kdf);
  const stretched = await stretchPassphrase(password, options.kdf);
  const { installationId, challenge } = options;
  const message = passwordMessage({ use, origin: location.origin, installationId, challenge });
  return { signature: toBase64url((await passwordKey(stretched)).sign(message)), stretched };
}

/**
 * A new password, and the account key sealed with it: one run of Argon2id for both. The costs are those of
 * {@link PASSWORD_COSTS} but in tests.
 */
export async function makePassword(
  password: string,
  accountKey: Uint8Array,
  context: Omit<SealContext, "protectorId">,
  costs: Argon2Costs = PASSWORD_COSTS,
): Promise<{ readonly password: NewPassword; readonly sealed: SealedCopy }> {
  const stretched = await stretchPassphrase(password, costs);
  try {
    const { salt, t, m, p } = stretched.kdf;
    const { verifyingKey } = await passwordKey(stretched);
    const sealed = await seal(accountKey, { stretched }, { ...context, protectorId: "passphrase" });
    return { password: { salt, t, m, p, verifyingKey }, sealed };
  } finally {
    stretched.root.fill(0);
  }
}

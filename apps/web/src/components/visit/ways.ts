// The three ways to sign in, as the pages compare them (docs/adr/0057): what each one asks, how strong it is, what it
// stops, and what losing a phone changes.
import type { MessageKey } from "../../i18n/messages.js";

export type WayIn = "passkey" | "totp" | "password";

interface WayWords {
  readonly name: MessageKey;
  readonly text: MessageKey;
  readonly strength: MessageKey;
  readonly level: 1 | 2 | 3;
  readonly each: MessageKey;
  readonly attacked: MessageKey;
  /** For whoever holds the rescue file, then for an invited administrator, who has recovery codes alone. */
  readonly lost: readonly [MessageKey, MessageKey];
}

export const WAYS: Readonly<Record<WayIn, WayWords>> = {
  passkey: {
    name: "visit.account.passkey",
    text: "visit.account.passkeyText",
    strength: "visit.account.veryStrong",
    level: 3,
    each: "visit.account.passkeyEach",
    attacked: "visit.account.passkeyAttacked",
    lost: ["visit.account.passkeyLost", "visit.account.passkeyLostGuest"],
  },
  totp: {
    name: "visit.account.totp",
    text: "visit.account.totpText",
    strength: "visit.account.strong",
    level: 2,
    each: "visit.account.totpEach",
    attacked: "visit.account.totpAttacked",
    lost: ["visit.account.totpLost", "visit.account.totpLostGuest"],
  },
  password: {
    name: "visit.account.password",
    text: "visit.account.passwordText",
    strength: "visit.account.weak",
    level: 1,
    each: "visit.account.passwordEach",
    attacked: "visit.account.passwordAttacked",
    lost: ["visit.account.passwordLost", "visit.account.passwordLost"],
  },
};

export const WAY_ORDER: readonly WayIn[] = ["passkey", "totp", "password"];

// The three ways to sign in, as the pages compare them (docs/adr/0057): what each one asks, how strong it is, what it
// stops, and what losing a phone changes.
import type { Device, PasskeyInfo, WaysIn } from "../../api.js";
import type { MessageKey } from "../../i18n/messages.js";
import type { RadioOption } from "../../kit/index.js";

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

/** From the strongest to the weakest. */
export const WAY_ORDER: readonly WayIn[] = ["passkey", "totp", "password"];

type Translate = (key: MessageKey, values?: Record<string, string | number>) => string;

/** The three ways as cards to choose from, each with its strength; `texts`: other words for what each one asks. */
export function wayOptions(
  t: Translate,
  ways: readonly WayIn[] = WAY_ORDER,
  texts: Partial<Record<WayIn, { readonly name?: MessageKey; readonly text: MessageKey }>> = {},
): RadioOption<WayIn>[] {
  return ways.map((value) => ({
    value,
    label: t(texts[value]?.name ?? WAYS[value].name),
    hint: t(texts[value]?.text ?? WAYS[value].text),
    aside: { text: t(WAYS[value].strength), ...(WAYS[value].level === 1 ? { tone: "err" as const } : {}) },
    ...(value === "passkey" ? { note: t("visit.account.advised") } : {}),
  }));
}

/** The kinds of way in an account has, from the strongest to the weakest. */
export function waysOf(ways: WaysIn): WayIn[] {
  const has: Record<WayIn, boolean> = {
    passkey: ways.passkeys > 0,
    totp: ways.password && ways.totp,
    password: ways.password && !ways.totp,
  };
  return WAY_ORDER.filter((way) => has[way]);
}

/** The way an account is worth: whoever attacks it takes the weakest. An account being made has none yet. */
export function weakestOf(ways: WaysIn): WayIn | undefined {
  return waysOf(ways).at(-1);
}

/** The names of devices, the same in every language. */
const DEVICES: Readonly<Record<Device, string>> = {
  iphone: "iPhone",
  ipad: "iPad",
  android: "Android",
  mac: "Mac",
  windows: "Windows",
  chromebook: "Chromebook",
  linux: "Linux",
};

/** A passkey by the kind of device it was made on, when Pitrus knows it. */
export function passkeyName(t: Translate, { device }: Pick<PasskeyInfo, "device">): string {
  return device === null ? t("security.ways.passkey") : t("security.ways.passkeyOn", { device: DEVICES[device] });
}

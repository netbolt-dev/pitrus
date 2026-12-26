// What a page of the security did, said on the page of the ways in, where it leads back. The notice goes with the
// navigation, and once read it is gone: loading the page again does not say it again.
import type { RouteLocationRaw } from "vue-router";

import type { MessageKey } from "../../i18n/messages.js";

export const NOTICES = {
  added: "security.adding.done",
  replaced: "security.adding.replaced",
  signsInOnly: "security.adding.signsInOnly",
  notReplaced: "security.adding.notReplaced",
  passwordChanged: "security.newPassword.done",
  totpOn: "security.newTotp.doneOn",
  totpMoved: "security.newTotp.doneChange",
  totpOff: "security.ways.totpOff",
  removed: "security.ways.removed",
  nowOpens: "security.ways.nowOpens",
} as const satisfies Record<string, MessageKey>;
export type SecurityNotice = keyof typeof NOTICES;

/** The page of the ways in, with what was just done. */
export function waysWith(notice: SecurityNotice): RouteLocationRaw {
  return { name: "security-ways", state: { notice } };
}

export function takeNotice(): SecurityNotice | undefined {
  const state = history.state as { readonly notice?: unknown } | null;
  const notice = state?.notice;
  if (typeof notice !== "string" || !Object.hasOwn(NOTICES, notice)) return undefined;
  history.replaceState({ ...state, notice: undefined }, "");
  return notice as SecurityNotice;
}

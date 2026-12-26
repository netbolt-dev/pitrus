// The window that asks who is there, for an account that has a password (docs/adr/0057): the password, with its code
// when it has one, or a passkey when the account has both. An account with passkeys only never sees it: the browser
// asks for the passkey at once. The state below is reactive and holds no secret: what is typed goes from the inputs of
// the window to the promise of askConfirmation, never through Vue's state, which its developer tools show.

import { reactive } from "vue";

import { ApiFailure, type ErrorCode } from "../api.js";
import type { en } from "../i18n/en.js";

/** What the window says is about to change; the general sentence when the caller names nothing. */
export type ConfirmSubject = keyof (typeof en)["confirm"]["subjects"];

/** What the person chose to answer with. */
export type ConfirmChoice =
  { readonly way: "passkey" } | { readonly way: "password"; readonly password: string; readonly code?: string };

export interface ConfirmQuestion {
  readonly subject: ConfirmSubject | undefined;
  /** Whether a passkey may answer too. */
  readonly passkey: boolean;
  /** Whether the code of a TOTP goes with the password. */
  readonly totp: boolean;
  /** What the window shows first. */
  readonly first: "passkey" | "password";
}

export const confirmPrompt = reactive<{
  question: ConfirmQuestion | undefined;
  busy: boolean;
  error: ErrorCode | undefined;
}>({ question: undefined, busy: false, error: undefined });

let pending: { resolve: (choice: ConfirmChoice) => void; reject: (error: unknown) => void } | undefined;

/** Opens the window, or asks again after a refusal: what was typed stays in it, but the code. */
export function askConfirmation(question: ConfirmQuestion, error?: ErrorCode): Promise<ConfirmChoice> {
  // A question left without an answer by another action gives way: one window at a time.
  pending?.reject(new ApiFailure("unlock_cancelled"));
  if (error === undefined) confirmPrompt.question = question;
  confirmPrompt.busy = false;
  confirmPrompt.error = error;
  return new Promise((resolve, reject) => {
    pending = { resolve, reject };
  });
}

/** What the window calls with the person's answer: it stays open, busy, until the server took it. */
export function answerConfirmation(choice: ConfirmChoice): void {
  confirmPrompt.busy = true;
  confirmPrompt.error = undefined;
  pending?.resolve(choice);
  pending = undefined;
}

export function cancelConfirmation(): void {
  pending?.reject(new ApiFailure("unlock_cancelled"));
  pending = undefined;
  closeConfirmation();
}

export function closeConfirmation(): void {
  confirmPrompt.question = undefined;
  confirmPrompt.busy = false;
  confirmPrompt.error = undefined;
}

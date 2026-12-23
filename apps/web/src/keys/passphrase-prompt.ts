// The question an unlock asks when no passkey opens the account key: the passphrase, typed in a dialog of App.vue.
// The state below is reactive and holds no secret: the passphrase goes from the dialog's input element to the
// promise of askPassphrase, never through Vue's state, which its developer tools show.

import { reactive } from "vue";

import { ApiFailure, type ErrorCode } from "../api.js";

export const passphrasePrompt = reactive<{ open: boolean; busy: boolean; error: ErrorCode | undefined }>({
  open: false,
  busy: false,
  error: undefined,
});

let pending: { resolve: (passphrase: string) => void; reject: (error: unknown) => void } | undefined;

/** Opens the dialog, or asks again after a wrong passphrase; resolves with what the person types. */
export function askPassphrase(error?: ErrorCode): Promise<string> {
  passphrasePrompt.open = true;
  passphrasePrompt.busy = false;
  passphrasePrompt.error = error;
  return new Promise((resolve, reject) => {
    pending = { resolve, reject };
  });
}

/** What the dialog calls with the passphrase typed: the dialog stays open, busy, until the unlock ends. */
export function answerPassphrase(passphrase: string): void {
  passphrasePrompt.busy = true;
  pending?.resolve(passphrase);
  pending = undefined;
}

export function cancelPassphrase(): void {
  pending?.reject(new ApiFailure("unlock_cancelled"));
  pending = undefined;
  closePassphrasePrompt();
}

export function closePassphrasePrompt(): void {
  passphrasePrompt.open = false;
  passphrasePrompt.busy = false;
  passphrasePrompt.error = undefined;
}

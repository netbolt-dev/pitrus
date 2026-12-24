// What the first visit hands from its first page to the next ones (docs/adr/0054): the recovery codes of the account
// just created, which go into the rescue file, and its account key, which lets the last page have this browser remember
// the keys without unlocking them again. In memory only, never in the state of Vue, which its developer tools show; a
// reload of the page loses both: the rescue file then takes new codes, and the last page unlocks the keys.
import type { PrivateKey } from "@pitrus/core";

let codes: readonly string[] | undefined;
let accountKey: PrivateKey | undefined;

/** Keeps what the account's creation gave, for the pages that follow. */
export function keepForVisit(account: { recoveryCodes: readonly string[]; accountKey: PrivateKey | undefined }): void {
  codes = account.recoveryCodes;
  accountKey = account.accountKey;
}

/** The recovery codes no file holds yet; undefined once the visit was cut short. */
export function visitCodes(): readonly string[] | undefined {
  return codes;
}

export function visitAccountKey(): PrivateKey | undefined {
  return accountKey;
}

/** Forgets the codes, once the rescue file holds them. */
export function forgetVisitCodes(): void {
  codes = undefined;
}

/** Forgets everything: the visit is over, or its session is. */
export function endVisit(): void {
  codes = undefined;
  accountKey = undefined;
}

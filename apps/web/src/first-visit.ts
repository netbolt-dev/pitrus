// The first visit (docs/adr/0057): which of its steps is the next one to do, from what the server has saved, so that a
// visit cut short goes on where it stopped; and the rescue file while its step lasts. The file holds secrets: it stays
// in memory only, never in the state of Vue, which its developer tools show. A reload of the page loses it, and the
// step makes another.
import type { KeyPair } from "@pitrus/core";

import type { Installation } from "./api.js";

/** The steps every installation needs, in their order, then the recovery codes an invited administrator lacks. */
export type MissingStep = "account" | "storage" | "platform" | "rescue-file" | "recovery-codes";

/** The first step nobody has done yet; undefined once the installation can protect a database. */
export function missingStep(
  installation: Pick<Installation, "accountKey" | "inPlace" | "masterKey">,
): MissingStep | undefined {
  const { accountKey, inPlace, masterKey } = installation;
  if (!accountKey) return "account";
  if (!inPlace.storage) return "storage";
  if (!inPlace.platformAccess) return "platform";
  if (masterKey === "missing") return "rescue-file";
  return inPlace.recoveryCodes ? undefined : "recovery-codes";
}

/** The page of each missing step, by the name of its route. */
export const STEP_PAGES = {
  account: "key-setup",
  storage: "visit-storage",
  platform: "visit-platform",
  "rescue-file": "visit-rescue-file",
  "recovery-codes": "visit-codes",
} as const satisfies Record<MissingStep, string>;

/** The pages of the visit open while a step is missing: that step, and those before it, to look at them again. */
const OPEN: Record<MissingStep, readonly string[]> = {
  account: ["key-setup"],
  storage: ["visit", "visit-storage"],
  platform: ["visit", "visit-storage", "visit-platform"],
  "rescue-file": ["visit", "visit-storage", "visit-platform", "visit-rescue-file"],
  "recovery-codes": ["visit-codes"],
};

/**
 * Where the visit sends someone who asks for a page: the name of another page, or undefined to let them in. While a
 * step is missing, every page outside the visit leads to the one that says where it stopped; once none is, the pages
 * of the visit are over, but its optional step and its last page.
 */
export function visitGuard(
  installation: Pick<Installation, "accountKey" | "inPlace" | "masterKey">,
  page: string,
): string | undefined {
  const missing = missingStep(installation);
  if (missing !== undefined) {
    if (OPEN[missing].includes(page)) return undefined;
    // One page only for the account's own steps; for the others, a page that says what is done and what is left.
    if (missing === "account" || missing === "recovery-codes" || page.startsWith("visit-")) return STEP_PAGES[missing];
    return "visit";
  }
  if (page === "visit-done" || (page === "visit-alerts" && !installation.inPlace.alertChannel)) return undefined;
  return page === "key-setup" || page === "visit" || page.startsWith("visit-") ? "overview" : undefined;
}

/** The rescue file being kept: its key pair, not recorded yet, and its text, the same at each download. */
export interface PendingFile {
  readonly pair: KeyPair;
  readonly text: string;
}

let pending: PendingFile | undefined;

export function pendingFile(): PendingFile | undefined {
  return pending;
}

export function keepPendingFile(file: PendingFile): void {
  pending = file;
}

/** Forgets the file: its key is recorded, or the session is over. */
export function endVisit(): void {
  pending = undefined;
}

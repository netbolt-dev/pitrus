// What a recovery holds between its pages (keys/recovery.ts): the master key of the rescue file, and the passkey just
// made. In this module, never in Vue's state, which its developer tools show; a reload of the page forgets it, and so
// does the end of the session.
import type { PrivateKey } from "@pitrus/core";

interface Recovered {
  masterKey: PrivateKey | undefined;
  /** Asked again, not made again, when what follows it has to be done over. */
  passkey: string | undefined;
}

export const recovered: Recovered = { masterKey: undefined, passkey: undefined };

/** Forgets what the recovery held: it is over, or the session is. */
export function endRecovery(): void {
  recovered.masterKey = undefined;
  recovered.passkey = undefined;
}

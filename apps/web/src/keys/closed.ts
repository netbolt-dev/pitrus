import type { KeysOverview } from "../api.js";

/**
 * Whether the backups are closed to an account that has its key (docs/adr/0057): it came back without its rescue file,
 * or joined and nobody has verified it. While Pitrus keeps the master key, that is having no copy of it; when it does
 * not, each account gives the file, and it is a key nobody vouched for, to which no agent's key is sealed either.
 */
export function backupsClosedTo({ masterKey, administrators }: KeysOverview, accountId: string | undefined): boolean {
  const account = administrators.find(({ id }) => id === accountId);
  if (masterKey === null || account === undefined || account.publicKey === null) return false;
  return masterKey.kept ? !account.masterKey : !account.keyConfirmed;
}

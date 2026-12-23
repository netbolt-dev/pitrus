// Services created one at a time on each Dokploy (ADR 0014, amendment of 2026-12-20). Dokploy gives a service a member
// creates to that member by reading the member's list of services and writing it back: of two services created at
// once with the member's key, one can be left out of the list, and then refused to the key that created it. The
// adapter creates the services of a Dokploy one after the other, within the process, each read back with the key
// before the next is created. Given a lock folder, it also waits for the creations of the other processes of the machine
// that were given the same folder (`withFolderLock`): the development tools, which run several trials at once. It waits
// as long as they do (`SHARED_LOCK_WAIT_MS`), longer than they hold it.

import { dokployLockName, SHARED_LOCK_WAIT_MS, withFolderLock } from "./folder-lock.js";

/** The queue of each Dokploy, by its address: what the last creation started there settles to. */
const queues = new Map<string, Promise<void>>();

/**
 * Runs a creation once every creation started before it on the same Dokploy, by any session of the process, has
 * settled, and before any started after it; with `lockFolder`, also while no other process holding that folder's lock
 * of the same Dokploy creates. `create` makes the service and reads it back.
 */
export function createdOneAtATime<T>(dokploy: string, create: () => Promise<T>, lockFolder?: string): Promise<T> {
  const previous = queues.get(dokploy) ?? Promise.resolve();
  const created = previous.then(() =>
    lockFolder === undefined
      ? create()
      : withFolderLock(lockFolder, dokployLockName(dokploy), create, { timeoutMs: SHARED_LOCK_WAIT_MS }),
  );
  const settled = created.then(
    () => undefined,
    () => undefined,
  );
  queues.set(dokploy, settled);
  void settled.then(() => {
    if (queues.get(dokploy) === settled) queues.delete(dokploy);
  });
  return created;
}

/**
 * A service the adapter created that Dokploy then refuses to the same key: it exists, under its Pitrus name, but the
 * member's key does not see it. The message names the service and the remedy, never a secret.
 */
export class CreatedServiceHidden extends Error {
  constructor(readonly service: string) {
    super(
      `Dokploy refuses the service ${service} to the key that just created it: the owner of Dokploy opens it to ` +
        "the member, or deletes it, then the procedure goes on.",
    );
    this.name = "CreatedServiceHidden";
  }
}

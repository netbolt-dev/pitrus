// A browser's store in memory, for the tests: Node.js has no IndexedDB. It clones what it stores as IndexedDB does,
// so that a key kept there stays one no script can export.

import type { VaultRecord, VaultStore } from "./browser-vault.js";

export class MemoryStore implements VaultStore {
  readonly records = new Map<string, VaultRecord>();
  /** A browser that refuses to store anything, as some private windows do. */
  refuses = false;

  get(name: string): Promise<VaultRecord | undefined> {
    return this.refuses ? Promise.reject(new Error("refused")) : Promise.resolve(this.records.get(name));
  }

  put(name: string, record: VaultRecord): Promise<void> {
    if (this.refuses) return Promise.reject(new Error("refused"));
    this.records.set(name, structuredClone(record));
    return Promise.resolve();
  }

  delete(name: string): Promise<void> {
    if (this.refuses) return Promise.reject(new Error("refused"));
    this.records.delete(name);
    return Promise.resolve();
  }
}

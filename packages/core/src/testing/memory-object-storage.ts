// An object storage in memory, for the tests of the core and of the programs (repository/object-storage.ts). Beyond
// the port, it lets a test act as someone who writes in the bucket: replace, alter or delete any object.

import type { ObjectStorage, StoredObject } from "../repository/object-storage.js";

const CHUNK_BYTES = 64 * 1024;

function compareKeys(a: string, b: string): number {
  // The order of the UTF-8 bytes, as S3 lists keys: for the keys of a repository, which are ASCII, that of the
  // code units.
  return a < b ? -1 : a > b ? 1 : 0;
}

async function bytesOf(content: Uint8Array | ReadableStream<Uint8Array>): Promise<Uint8Array> {
  if (content instanceof Uint8Array) {
    return Uint8Array.from(content);
  }
  const reader = content.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/** An {@link ObjectStorage} in memory. */
export class MemoryObjectStorage implements ObjectStorage {
  readonly #objects = new Map<string, Uint8Array>();
  /** How many objects were read, by key: a test checks that an object was not downloaded. */
  readonly reads = new Map<string, number>();

  async put(key: string, content: Uint8Array | ReadableStream<Uint8Array>): Promise<void> {
    this.#objects.set(key, await bytesOf(content));
  }

  get(key: string): Promise<StoredObject | undefined> {
    const bytes = this.#objects.get(key);
    if (bytes === undefined) {
      return Promise.resolve(undefined);
    }
    this.reads.set(key, (this.reads.get(key) ?? 0) + 1);
    let offset = 0;
    const content = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        controller.enqueue(bytes.slice(offset, offset + CHUNK_BYTES));
        offset += CHUNK_BYTES;
      },
    });
    return Promise.resolve({ size: bytes.length, content });
  }

  /** The bytes of an object at once, for a fake that cannot wait: a fake job's task. */
  peek(key: string): Uint8Array | undefined {
    return this.#objects.get(key);
  }

  stat(key: string): Promise<{ readonly size: number } | undefined> {
    const bytes = this.#objects.get(key);
    return Promise.resolve(bytes === undefined ? undefined : { size: bytes.length });
  }

  async *list(prefix: string): AsyncIterable<string> {
    const keys = [...this.#objects.keys()].filter((key) => key.startsWith(prefix)).sort(compareKeys);
    for (const key of keys) {
      await Promise.resolve();
      yield key;
    }
  }

  delete(key: string): Promise<void> {
    this.#objects.delete(key);
    return Promise.resolve();
  }

  /** Every key, sorted. */
  keys(): string[] {
    return [...this.#objects.keys()].sort(compareKeys);
  }

  /** A copy of the bytes of an object. */
  bytes(key: string): Uint8Array | undefined {
    const bytes = this.#objects.get(key);
    return bytes === undefined ? undefined : Uint8Array.from(bytes);
  }

  /** Changes an object's bytes in place, as someone who writes in the bucket could. */
  alter(key: string, change: (bytes: Uint8Array) => Uint8Array): void {
    const bytes = this.#objects.get(key);
    if (bytes === undefined) {
      throw new Error(`No object under ${key}.`);
    }
    this.#objects.set(key, change(Uint8Array.from(bytes)));
  }

  /** A copy of every object, to put back later with {@link MemoryObjectStorage.restore}. */
  snapshot(): ReadonlyMap<string, Uint8Array> {
    return new Map([...this.#objects].map(([key, bytes]) => [key, Uint8Array.from(bytes)]));
  }

  /** Puts back the objects of a snapshot, as someone who restores older versions of objects in the bucket could. */
  restore(snapshot: ReadonlyMap<string, Uint8Array>, keys: readonly string[] = [...snapshot.keys()]): void {
    for (const key of keys) {
      const bytes = snapshot.get(key);
      if (bytes === undefined) {
        this.#objects.delete(key);
      } else {
        this.#objects.set(key, Uint8Array.from(bytes));
      }
    }
  }
}

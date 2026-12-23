// The contract of the object storage port (repository/object-storage.ts), which the storage in memory and each real
// adapter replay. The subject is an empty storage, or an empty prefix of one, that the checks may write in.

import type { ObjectStorage } from "../repository/object-storage.js";
import { type ContractCheck, ensure } from "./contract.js";

/** What the tests of an object storage adapter prepare for its contract. */
export interface ObjectStorageContractSubject {
  /** A storage that holds no object, or whose keys all lie outside the prefix below. */
  readonly storage: ObjectStorage;
  /** Where the checks write: every key they use starts with it. Default: none. */
  readonly prefix?: string;
}

async function read(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

async function list(storage: ObjectStorage, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  for await (const key of storage.list(prefix)) {
    keys.push(key);
  }
  return keys;
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

function patterned(length: number, seed: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    bytes[i] = (i * 31 + seed) & 0xff;
  }
  return bytes;
}

function streamOf(bytes: Uint8Array, chunk: number): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(offset, offset + chunk));
      offset += chunk;
    },
  });
}

/** The checks every object storage adapter passes. */
export const objectStorageContract: readonly ContractCheck<ObjectStorageContractSubject>[] = [
  {
    name: "gives back the bytes it was given, from bytes or from a stream, with their size",
    async run({ storage, prefix = "" }) {
      const small = patterned(1000, 1);
      const large = patterned(300 * 1024 + 7, 2);
      await storage.put(`${prefix}contract/small`, small);
      await storage.put(`${prefix}contract/large`, streamOf(large, 64 * 1024));
      for (const [key, bytes] of [
        [`${prefix}contract/small`, small],
        [`${prefix}contract/large`, large],
      ] as const) {
        const object = await storage.get(key);
        ensure(object !== undefined, `get gives nothing for ${key}, which was put.`);
        ensure(object.size === bytes.length, `get reports a size other than that of ${key}.`);
        ensure(equal(await read(object.content), bytes), `get gives other bytes than those put under ${key}.`);
        const stat = await storage.stat(key);
        ensure(stat?.size === bytes.length, `stat reports a size other than that of ${key}.`);
      }
    },
  },
  {
    name: "replaces an object put again under the same key",
    async run({ storage, prefix = "" }) {
      const key = `${prefix}contract/replaced`;
      await storage.put(key, patterned(100, 3));
      const replacement = patterned(50, 4);
      await storage.put(key, replacement);
      const object = await storage.get(key);
      ensure(object !== undefined && equal(await read(object.content), replacement), "put does not replace an object.");
    },
  },
  {
    name: "gives undefined for a missing object, and deletes without failing",
    async run({ storage, prefix = "" }) {
      const key = `${prefix}contract/missing`;
      ensure((await storage.get(key)) === undefined, "get gives an object for a key that holds none.");
      ensure((await storage.stat(key)) === undefined, "stat gives a size for a key that holds none.");
      await storage.delete(key);
      await storage.put(key, patterned(10, 5));
      await storage.delete(key);
      ensure((await storage.get(key)) === undefined, "get gives an object that was deleted.");
    },
  },
  {
    name: "lists the keys under a prefix, at any depth, in the order of their bytes",
    async run({ storage, prefix = "" }) {
      const keys = ["listing/b", "listing/a/2", "listing/a/10", "listing-other/x", "listing/c/d/e"].map(
        (key) => `${prefix}contract/${key}`,
      );
      for (const key of keys) {
        await storage.put(key, patterned(1, 6));
      }
      const listed = await list(storage, `${prefix}contract/listing/`);
      const expected = keys.filter((key) => key.startsWith(`${prefix}contract/listing/`)).sort();
      ensure(
        listed.length === expected.length && listed.every((key, index) => key === expected[index]),
        "list does not give exactly the keys under the prefix, in order.",
      );
    },
  },
];

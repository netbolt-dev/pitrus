// Reading the objects of a repository against what a verified document records (docs/adr/0008-repository-format.md):
// an object is used only if an index lists it; its size is checked before anything is read or decrypted; its digest
// as it streams. A stream that reads an object, or decrypts it, ends without an error only once the digest matched:
// until then, what it gave is untrusted.

import { PrivateKey, type PublicKey } from "../encryption/keys.js";
import type { StreamEncryption } from "../encryption/stream-encryption.js";
import { type ChainIndex, findListedObject, type ObjectRecord } from "./chain-index.js";
import { digestFromHash, nobleSha256, type Sha256Factory } from "./digest.js";
import { RepositoryError } from "./errors.js";
import type { ObjectStorage } from "./object-storage.js";

/** How objects are checked. */
export interface ObjectReadOptions {
  /** The SHA-256 implementation; @noble/hashes by default. */
  readonly sha256?: Sha256Factory;
}

/** An object being read, and the promise of its verification. */
export interface VerifiedObject {
  /**
   * The object's bytes. The stream fails with a {@link RepositoryError} instead of ending if the object turns out
   * larger or smaller than recorded, or of another digest: until it ends without an error, its bytes are untrusted.
   */
  readonly content: ReadableStream<Uint8Array>;
  /** Settles when the content has been read to its end and matched; rejects as the stream fails, or if cancelled. */
  readonly verified: Promise<void>;
}

function verifying(content: ReadableStream<Uint8Array>, record: ObjectRecord, sha256: Sha256Factory): VerifiedObject {
  const hash = sha256();
  const reader = content.getReader();
  let size = 0;
  let settle: { resolve: () => void; reject: (reason: unknown) => void } | undefined;
  const verified = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject };
  });
  // Whoever reads the stream alone sees its error; the promise must not also raise an unhandled rejection.
  verified.catch(() => undefined);

  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const refuse = (error: RepositoryError): void => {
          settle?.reject(error);
          controller.error(error);
        };
        let result;
        try {
          result = await reader.read();
        } catch (error) {
          settle?.reject(error);
          controller.error(error);
          return;
        }
        if (result.done) {
          if (size !== record.size) {
            refuse(new RepositoryError("size-mismatch", record.key, "The object is shorter than its index records."));
          } else if (digestFromHash(hash.digest()) !== record.digest) {
            refuse(new RepositoryError("digest-mismatch", record.key, "The object's digest differs from its index's."));
          } else {
            settle?.resolve();
            controller.close();
          }
          return;
        }
        size += result.value.length;
        if (size > record.size) {
          refuse(new RepositoryError("size-mismatch", record.key, "The object is longer than its index records."));
          await reader.cancel();
          return;
        }
        hash.update(result.value);
        controller.enqueue(result.value);
      },
      async cancel(reason) {
        settle?.reject(new RepositoryError("missing-object", record.key, "The object was not read to its end."));
        await reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
  return { content: stream, verified };
}

/**
 * Opens an object that a verified document records, checking its size before reading any of it, and its digest as it
 * streams.
 *
 * @throws {RepositoryError} `missing-object` if the storage holds no such object; `size-mismatch` if the size the
 *   storage reports differs from the record, before any byte is read.
 */
export async function openVerifiedObject(
  storage: ObjectStorage,
  record: ObjectRecord,
  options: ObjectReadOptions = {},
): Promise<VerifiedObject> {
  const object = await storage.get(record.key);
  if (object === undefined) {
    throw new RepositoryError("missing-object", record.key, "The object its index lists is missing.");
  }
  if (object.size !== record.size) {
    await object.content.cancel();
    throw new RepositoryError("size-mismatch", record.key, "The object's size differs from its index's.");
  }
  return verifying(object.content, record, options.sha256 ?? nobleSha256);
}

/**
 * Opens an object of a chain by its key, as a restore does: only if the chain's verified index lists it.
 *
 * @throws {RepositoryError} `unlisted-object` if the index does not list the key; then as {@link openVerifiedObject}.
 */
export async function openListedObject(
  storage: ObjectStorage,
  index: ChainIndex,
  key: string,
  options: ObjectReadOptions = {},
): Promise<VerifiedObject> {
  const record = findListedObject(index, key);
  if (record === undefined) {
    throw new RepositoryError("unlisted-object", key, "The chain's index does not list this object: it is not used.");
  }
  return openVerifiedObject(storage, record, options);
}

/**
 * Opens and decrypts an object that a verified document records. The size is checked before decryption starts; the
 * digest as the object streams, and the decrypted stream ends without an error only once it matched. Until then,
 * whoever reads the decrypted stream holds untrusted bytes: a restore writes them to a file it uses, or renames into
 * place, only after the end, and deletes the file on an error.
 *
 * @throws {RepositoryError} As {@link openVerifiedObject}; and the errors of {@link StreamEncryption.decrypt}.
 */
export async function decryptVerifiedObject(
  storage: ObjectStorage,
  encryption: StreamEncryption,
  record: ObjectRecord,
  privateKeys: readonly PrivateKey[],
  options: ObjectReadOptions = {},
): Promise<ReadableStream<Uint8Array>> {
  const object = await openVerifiedObject(storage, record, options);
  let plaintext: ReadableStream<Uint8Array>;
  try {
    plaintext = await encryption.decrypt(object.content, privateKeys);
  } catch (error) {
    await object.content.cancel().catch(() => undefined);
    throw error;
  }
  // The verifying stream errors instead of ending when the size or the digest does not match, and age passes the error
  // on: the plaintext stream fails too, and never ends before the whole object verified.
  return plaintext;
}

/** The largest object read whole into memory by {@link readVerifiedObject}. */
const MAX_SMALL_OBJECT_BYTES = 1024 * 1024;

/**
 * Reads a small object whole, verified: a sealed chain key, for instance.
 *
 * @throws {RepositoryError} As {@link openVerifiedObject}, and as the stream fails.
 */
export async function readVerifiedObject(
  storage: ObjectStorage,
  record: ObjectRecord,
  options: ObjectReadOptions = {},
): Promise<Uint8Array> {
  if (record.size > MAX_SMALL_OBJECT_BYTES) {
    throw new RepositoryError("size-mismatch", record.key, "The object is too large to be read whole.");
  }
  const object = await openVerifiedObject(storage, record, options);
  const bytes = new Uint8Array(record.size);
  let offset = 0;
  const reader = object.content.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return bytes;
    }
    bytes.set(value, offset);
    offset += value.length;
  }
}

function streamOfBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function bytesOfStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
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

/**
 * Seals a chain's private key to the master public key, as the agent stores it under `key` in the chain's folder: an
 * age file whose content is the private key's text, which `age --decrypt` with the master key opens too.
 */
export async function sealChainKey(
  encryption: StreamEncryption,
  chainKey: PrivateKey,
  masterKey: PublicKey,
): Promise<Uint8Array> {
  return bytesOfStream(
    await encryption.encrypt(streamOfBytes(new TextEncoder().encode(chainKey.reveal())), [masterKey]),
  );
}

/**
 * Opens a sealed chain key with the master private key.
 *
 * @throws If the master key does not open it, or it does not hold a hybrid private key. No message quotes a key.
 */
export async function unsealChainKey(
  encryption: StreamEncryption,
  sealed: Uint8Array,
  masterKey: PrivateKey,
): Promise<PrivateKey> {
  const text = await bytesOfStream(await encryption.decrypt(streamOfBytes(sealed), [masterKey]));
  try {
    return PrivateKey.parse(new TextDecoder("utf-8", { fatal: true }).decode(text));
  } catch {
    throw new Error("The sealed chain key does not hold a hybrid post-quantum private key.");
  } finally {
    text.fill(0);
  }
}

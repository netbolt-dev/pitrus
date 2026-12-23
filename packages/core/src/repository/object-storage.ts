// The object storage port (architecture, section 4.8): where a repository is stored, an S3-compatible bucket in the
// first version. Keys are relative to the repository; the adapter puts them under the installation's prefix and
// reaches its own destination. Contents are web streams, which Node.js and browsers share.

/** An object read from the storage. */
export interface StoredObject {
  /** Its size in bytes, as the storage reports it before the content is read. */
  readonly size: number;
  /** Its bytes; cancel the stream to stop the download. */
  readonly content: ReadableStream<Uint8Array>;
}

/**
 * The object storage port. Its errors are those of the storage (network, access): it never fails for a missing
 * object, which `get` and `stat` give as undefined.
 */
export interface ObjectStorage {
  /** Writes an object, replacing any object under the same key. Resolves once the object is stored in full. */
  put(key: string, content: Uint8Array | ReadableStream<Uint8Array>): Promise<void>;

  /** Reads an object, or gives undefined if there is none under the key. */
  get(key: string): Promise<StoredObject | undefined>;

  /** The size of an object without reading it, or undefined if there is none under the key. */
  stat(key: string): Promise<{ readonly size: number } | undefined>;

  /** The keys of every object whose key starts with the prefix, at any depth, in the order of their UTF-8 bytes. */
  list(prefix: string): AsyncIterable<string>;

  /**
   * Deletes an object; deleting a key that holds none succeeds.
   *
   * @throws {@link AccessDeniedError} If the storage refuses the key the deletion: a key that may only write.
   */
  delete(key: string): Promise<void>;
}

/** A refusal of access by the storage: the key may not do what was asked, as a key that may only write deletes. */
export class AccessDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccessDeniedError";
  }
}

/** Reads a whole object into memory, or gives undefined if there is none: for small objects only. */
export async function readObjectBytes(
  storage: ObjectStorage,
  key: string,
  maxBytes: number,
): Promise<Uint8Array | undefined> {
  const object = await storage.get(key);
  if (object === undefined) {
    return undefined;
  }
  if (object.size > maxBytes) {
    await object.content.cancel();
    throw new Error(`The object is larger than the ${String(maxBytes)} bytes expected (${key}).`);
  }
  const reader = object.content.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    length += value.length;
    if (length > maxBytes) {
      await reader.cancel();
      throw new Error(`The object is larger than the ${String(maxBytes)} bytes expected (${key}).`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

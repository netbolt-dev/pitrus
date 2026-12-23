// The digest of an object of the repository: SHA-256 of its stored bytes, which are encrypted
// (docs/adr/0008-repository-format.md). It is computed while the object streams, at upload as at download.

import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

declare const digestBrand: unique symbol;

/** The digest of an object as the index records it: `sha256:` and 64 lower-case hexadecimal digits. */
export type Digest = string & { readonly [digestBrand]: true };

const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/u;

/**
 * Reads a digest from its text.
 *
 * @throws If the text is not a SHA-256 digest as the repository writes it.
 */
export function parseDigest(text: string): Digest {
  if (!DIGEST_PATTERN.test(text)) {
    throw new Error("Not a digest: expected sha256: and 64 lower-case hexadecimal digits.");
  }
  return text as Digest;
}

/** An incremental SHA-256 computation. */
export interface Sha256 {
  update(bytes: Uint8Array): void;
  /** The 32 bytes of the hash of everything given to {@link Sha256.update}. */
  digest(): Uint8Array;
}

/**
 * Makes incremental SHA-256 computations. The default is @noble/hashes, in plain JavaScript, which runs everywhere
 * the core does (about 300 MB/s on an Apple M1 Pro); a program in Node.js can pass the hash of `node:crypto`, several
 * times faster, as long as it gives the same bytes.
 */
export type Sha256Factory = () => Sha256;

/** SHA-256 by @noble/hashes. */
export const nobleSha256: Sha256Factory = () => {
  const hash = sha256.create();
  return {
    update: (bytes) => hash.update(bytes),
    digest: () => hash.digest(),
  };
};

/** The digest whose SHA-256 hash is these 32 bytes. */
export function digestFromHash(hash: Uint8Array): Digest {
  return `sha256:${bytesToHex(hash)}` as Digest;
}

/** The digest of bytes held in memory. */
export function digestOf(bytes: Uint8Array, factory: Sha256Factory = nobleSha256): Digest {
  const hash = factory();
  hash.update(bytes);
  return digestFromHash(hash.digest());
}

/** What a stream held, once read to its end: its size in bytes and its digest. */
export interface Measure {
  readonly size: number;
  readonly digest: Digest;
}

/**
 * Passes a stream through unchanged while measuring it, as the agent does with what it uploads: `measure` settles
 * once the stream has been read to its end, and rejects if it fails or is cancelled. Cancelling the stream cancels
 * the source.
 */
export function measuredStream(
  source: ReadableStream<Uint8Array>,
  factory: Sha256Factory = nobleSha256,
): { readonly stream: ReadableStream<Uint8Array>; readonly measure: Promise<Measure> } {
  const hash = factory();
  let size = 0;
  let settle: { resolve: (measure: Measure) => void; reject: (reason: unknown) => void } | undefined;
  const measure = new Promise<Measure>((resolve, reject) => {
    settle = { resolve, reject };
  });
  // Whoever ignores the measure must not leave a rejection unhandled; whoever awaits it still sees it.
  measure.catch(() => undefined);
  const reader = source.getReader();
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            settle?.resolve({ size, digest: digestFromHash(hash.digest()) });
            controller.close();
            return;
          }
          size += value.length;
          hash.update(value);
          controller.enqueue(value);
        } catch (error) {
          settle?.reject(error);
          controller.error(error);
        }
      },
      async cancel(reason) {
        settle?.reject(new Error("The measured stream was cancelled."));
        await reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, measure };
}

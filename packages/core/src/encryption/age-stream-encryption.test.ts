import { Readable } from "node:stream";

import { generateX25519Identity, identityToRecipient } from "age-encryption";
import { describe, expect, it, vi } from "vitest";

import { ageStreamEncryption as encryption } from "./age-stream-encryption.js";
import type { PublicKey } from "./keys.js";
import { bytesOf, patternedBytes, streamOf } from "./streams.test-support.js";

const CHUNK = 64 * 1024;

async function encrypt(plaintext: Uint8Array, recipients: readonly PublicKey[]): Promise<Uint8Array> {
  return bytesOf(await encryption.encrypt(streamOf(plaintext, 7000), recipients));
}

describe("age stream encryption", () => {
  // Sizes around the 64 KiB chunks of age, where the last chunk is empty, full or partial.
  it.each([0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 3 * CHUNK, 3 * CHUNK + 12345])(
    "gives back a stream of %i bytes",
    async (size) => {
      const { publicKey, privateKey } = await encryption.generateKeyPair();
      const plaintext = patternedBytes(size);
      const ciphertext = await encrypt(plaintext, [publicKey]);
      expect(ciphertext.length).toBeGreaterThan(size);
      const decrypted = await bytesOf(await encryption.decrypt(streamOf(ciphertext, 5000), [privateKey]));
      expect(decrypted).toEqual(plaintext);
    },
  );

  it("writes a hybrid post-quantum stanza in the header, and nothing in clear", async () => {
    const { publicKey } = await encryption.generateKeyPair();
    const plaintext = new TextEncoder().encode("a recognisable plaintext ".repeat(100));
    const ciphertext = await encrypt(plaintext, [publicKey]);
    const text = new TextDecoder("latin1").decode(ciphertext);
    expect(text.startsWith("age-encryption.org/v1\n-> mlkem768x25519 ")).toBe(true);
    expect(text).not.toContain("a recognisable plaintext");
  });

  it("lets each recipient decrypt alone", async () => {
    const first = await encryption.generateKeyPair();
    const second = await encryption.generateKeyPair();
    const plaintext = patternedBytes(2 * CHUNK + 5);
    const ciphertext = await encrypt(plaintext, [first.publicKey, second.publicKey]);
    for (const { privateKey } of [first, second]) {
      expect(await bytesOf(await encryption.decrypt(streamOf(ciphertext), [privateKey]))).toEqual(plaintext);
    }
  });

  it("refuses to decrypt with a key the stream was not encrypted for", async () => {
    const { publicKey } = await encryption.generateKeyPair();
    const other = await encryption.generateKeyPair();
    const ciphertext = await encrypt(patternedBytes(100), [publicKey]);
    await expect(encryption.decrypt(streamOf(ciphertext), [other.privateKey])).rejects.toThrow();
  });

  it("fails when the stream is cut at a chunk boundary, after giving the chunks before it", async () => {
    const { publicKey, privateKey } = await encryption.generateKeyPair();
    const plaintext = patternedBytes(3 * CHUNK + 100);
    const ciphertext = await encrypt(plaintext, [publicKey]);
    // Drop the last, partial chunk: what is left ends with a full chunk that is not marked as the last one.
    const cut = ciphertext.subarray(0, ciphertext.length - (100 + 16));
    const chunks: Uint8Array[] = [];
    const decrypted = await encryption.decrypt(streamOf(cut), [privateKey]);
    await expect(
      (async () => {
        for await (const chunk of decrypted) {
          chunks.push(chunk);
        }
      })(),
    ).rejects.toThrow();
    expect(chunks.length).toBeGreaterThan(0);
  });

  it("fails when a byte of the payload is altered", async () => {
    const { publicKey, privateKey } = await encryption.generateKeyPair();
    const ciphertext = await encrypt(patternedBytes(2 * CHUNK), [publicKey]);
    const altered = ciphertext.slice();
    const index = altered.length - CHUNK;
    altered[index] = (altered[index] ?? 0) ^ 1;
    await expect(bytesOf(await encryption.decrypt(streamOf(altered), [privateKey]))).rejects.toThrow(
      "Cannot decrypt: the stream is damaged or cut short.",
    );
  });

  it("passes on the errors of the encrypted stream's source as they are", async () => {
    const { publicKey, privateKey } = await encryption.generateKeyPair();
    const ciphertext = await encrypt(patternedBytes(3 * CHUNK), [publicKey]);
    let sent = 0;
    const failing = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= CHUNK) {
          controller.error(new Error("the network broke"));
          return;
        }
        controller.enqueue(ciphertext.slice(sent, sent + 4096));
        sent += 4096;
      },
    });
    await expect(bytesOf(await encryption.decrypt(failing, [privateKey]))).rejects.toThrow("the network broke");
  });

  it("fails when the plaintext stream fails", async () => {
    const { publicKey } = await encryption.generateKeyPair();
    const failing = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("the source broke"));
      },
    });
    await expect(bytesOf(await encryption.encrypt(failing, [publicKey]))).rejects.toThrow("the source broke");
  });

  it("refuses an empty list of recipients or of keys", async () => {
    await expect(encryption.encrypt(streamOf(new Uint8Array(1)), [])).rejects.toThrow("at least one recipient");
    await expect(encryption.decrypt(streamOf(new Uint8Array(1)), [])).rejects.toThrow("at least one private key");
  });

  it("refuses a classic X25519 recipient passed around the type checks", async () => {
    const x25519 = await identityToRecipient(await generateX25519Identity());
    await expect(encryption.encrypt(streamOf(new Uint8Array(1)), [x25519 as PublicKey])).rejects.toThrow(
      "Not a hybrid post-quantum public key",
    );
  });

  it("refuses a Node.js stream, which the library would take for an empty file", async () => {
    const { publicKey, privateKey } = await encryption.generateKeyPair();
    const nodeStream = (): ReadableStream<Uint8Array> =>
      Readable.from([new Uint8Array(10)]) as unknown as ReadableStream<Uint8Array>;
    await expect(encryption.encrypt(nodeStream(), [publicKey])).rejects.toThrow(TypeError);
    await expect(encryption.decrypt(nodeStream(), [privateKey])).rejects.toThrow("must be a web ReadableStream");
  });
});

describe("errors of the decryption", () => {
  /** The message and the stack of the error a promise rejects with, causes included. */
  async function rejectionText(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
    } catch (error) {
      const parts: string[] = [];
      let current: unknown = error;
      while (current instanceof Error) {
        parts.push(current.message, current.stack ?? "");
        current = current.cause;
      }
      return parts.join("\n");
    }
    throw new Error("The promise did not reject.");
  }

  it("never quote the stream, when it is not an age file: a private key decrypted by mistake", async () => {
    const { privateKey } = await encryption.generateKeyPair();
    const keyFile = new TextEncoder().encode(`${privateKey.reveal()}\n`);
    const text = await rejectionText(encryption.decrypt(streamOf(keyFile), [privateKey]));
    expect(text).toContain("Cannot decrypt: not an age stream");
    expect(text).not.toContain(privateKey.reveal().slice(20, 40));
  });

  it("never quote a header line", async () => {
    const { privateKey } = await encryption.generateKeyPair();
    const header = new TextEncoder().encode("age-encryption.org/v1\n-> secret-looking-stanza\n--- AAAA\n");
    const text = await rejectionText(encryption.decrypt(streamOf(header), [privateKey]));
    expect(text).toContain("Cannot decrypt");
    expect(text).not.toContain("secret-looking-stanza");
  });

  it("say when none of the keys opens the stream", async () => {
    const { publicKey } = await encryption.generateKeyPair();
    const other = await encryption.generateKeyPair();
    const ciphertext = await encrypt(patternedBytes(10), [publicKey]);
    await expect(encryption.decrypt(streamOf(ciphertext), [other.privateKey])).rejects.toThrow(
      "Cannot decrypt: none of the private keys opens this stream.",
    );
  });

  it("come after reading 16 KiB of a header at most", async () => {
    const { privateKey } = await encryption.generateKeyPair();
    const line = new TextEncoder().encode("-> stanza without end\n");
    let pulled = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("age-encryption.org/v1\n"));
      },
      pull(controller) {
        controller.enqueue(line.slice());
        pulled += line.length;
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(encryption.decrypt(endless, [privateKey])).rejects.toThrow("header is damaged or too long");
    expect(pulled).toBeLessThan(17 * 1024);
    expect(cancelled).toBe(true);
  });
});

describe("backpressure and cancellation", () => {
  /** An endless or finite source that counts the chunks pulled from it, and whether it was cancelled. */
  function countingSource(chunk: (index: number) => Uint8Array | undefined) {
    const state = { pulled: 0, cancelled: false, reason: undefined as unknown };
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = chunk(state.pulled);
        if (next === undefined) {
          controller.close();
          return;
        }
        state.pulled += 1;
        controller.enqueue(next);
      },
      cancel(reason) {
        state.cancelled = true;
        state.reason = reason;
      },
    });
    return { stream, state };
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  it("encryption pulls only what is read, and a cancel reaches the source", async () => {
    const { publicKey } = await encryption.generateKeyPair();
    const source = countingSource(() => patternedBytes(CHUNK));
    const reader = (await encryption.encrypt(source.stream, [publicKey])).getReader();
    for (let i = 0; i < 3; i++) {
      await reader.read();
    }
    await settle();
    // An endless source: what was pulled is what the reader asked for, and the small buffers of the pipes.
    expect(source.state.pulled).toBeLessThan(10);
    await reader.cancel(new Error("the upload failed"));
    await vi.waitFor(() => {
      expect(source.state.cancelled).toBe(true);
    });
    expect(source.state.reason).toEqual(new Error("the upload failed"));
  });

  it("decryption pulls only what is read, and a cancel reaches the source", async () => {
    const { publicKey, privateKey } = await encryption.generateKeyPair();
    const ciphertext = await encrypt(patternedBytes(64 * CHUNK), [publicKey]);
    const source = countingSource((index) =>
      index * CHUNK < ciphertext.length ? ciphertext.slice(index * CHUNK, (index + 1) * CHUNK) : undefined,
    );
    const reader = (await encryption.decrypt(source.stream, [privateKey])).getReader();
    for (let i = 0; i < 3; i++) {
      await reader.read();
    }
    await settle();
    expect(source.state.pulled).toBeLessThan(10);
    await reader.cancel(new Error("the restore stopped"));
    await vi.waitFor(() => {
      expect(source.state.cancelled).toBe(true);
    });
    expect(source.state.reason).toEqual(new Error("the restore stopped"));
  });
});

import { Decrypter, Encrypter, generateHybridIdentity, identityToRecipient } from "age-encryption";

import { parsePublicKey, PrivateKey, type PublicKey } from "./keys.js";
import type { StreamEncryption } from "./stream-encryption.js";

// The longest header read before giving up on a stream. A header holds a line of version, a stanza of about 1.6 KiB
// per hybrid recipient, and a line of MAC: 16 KiB leave room for 9 recipients, where Pitrus uses one or two.
const MAX_HEADER_BYTES = 16 * 1024;

// The errors of the library can quote its input: the first line of a stream that is not an age file, which could be
// a private key decrypted by mistake, or the text of a key. Pitrus throws these instead, and never chains the
// original as a cause.
const NOT_AN_AGE_STREAM = "Cannot decrypt: not an age stream, or its header is damaged or too long.";
const NO_KEY_OPENS_IT = "Cannot decrypt: none of the private keys opens this stream.";
const DAMAGED_PAYLOAD = "Cannot decrypt: the stream is damaged or cut short.";
const NO_MATCH_MESSAGE = "no identity matched any of the file's recipients";

/** Refuses what is not a web stream, which the library would take for bytes, and encrypt as an empty file. */
function requireWebStream(stream: unknown, what: string): void {
  if (!(stream instanceof ReadableStream)) {
    throw new TypeError(`The ${what} must be a web ReadableStream: convert a Node.js stream with Readable.toWeb.`);
  }
}

type ReadResult = Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>;

/** Errors of the stream that is decrypted, passed on as they are: they come from its source, not from its content. */
const sourceErrors = new WeakSet<object>();

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

const MAC_LINE_START = new TextEncoder().encode("\n--- ");
const NEWLINE = 0x0a;

/** Where the header ends, after the line of its MAC, the only line that starts with "--- ". */
function headerEnd(bytes: Uint8Array): number | undefined {
  for (let i = 0; i + MAC_LINE_START.length <= bytes.length; i++) {
    if (MAC_LINE_START.every((byte, j) => bytes[i + j] === byte)) {
      const end = bytes.indexOf(NEWLINE, i + MAC_LINE_START.length);
      return end === -1 ? undefined : end + 1;
    }
  }
  return undefined;
}

/**
 * Reads the header of a stream, at most {@link MAX_HEADER_BYTES}, and gives back the whole stream, pulled on demand.
 * The library would read a header of any length, into memory.
 */
async function withBoundedHeader(ciphertext: ReadableStream<Uint8Array>): Promise<ReadableStream<Uint8Array>> {
  const reader = ciphertext.getReader();
  const read = async (): Promise<ReadResult> => {
    try {
      return await reader.read();
    } catch (error) {
      if (typeof error === "object" && error !== null) {
        sourceErrors.add(error);
      }
      throw error;
    }
  };

  const chunks: Uint8Array[] = [];
  let buffered: Uint8Array = new Uint8Array();
  for (;;) {
    const end = headerEnd(buffered);
    if (end !== undefined && end <= MAX_HEADER_BYTES) {
      break;
    }
    if (end !== undefined || buffered.length > MAX_HEADER_BYTES) {
      await reader.cancel(new Error(NOT_AN_AGE_STREAM));
      throw new Error(NOT_AN_AGE_STREAM);
    }
    const { done, value } = await read();
    if (done) {
      throw new Error(NOT_AN_AGE_STREAM);
    }
    chunks.push(value);
    buffered = concat(chunks);
  }

  let pending: Uint8Array | undefined = buffered;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (pending !== undefined) {
          controller.enqueue(pending);
          pending = undefined;
          return;
        }
        const { done, value } = await read();
        if (done) {
          controller.close();
        } else {
          controller.enqueue(value);
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}

/** The decrypted stream, with neutral errors for damaged content, and the errors of the source as they are. */
function withNeutralErrors(plaintext: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = plaintext.getReader();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        let result: ReadResult;
        try {
          result = await reader.read();
        } catch (error) {
          const fromSource = typeof error === "object" && error !== null && sourceErrors.has(error);
          controller.error(fromSource ? error : new Error(DAMAGED_PAYLOAD));
          return;
        }
        if (result.done) {
          controller.close();
        } else {
          controller.enqueue(result.value);
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}

/**
 * The public key of a private key: what the repository verification compares with the public key a chain records,
 * once it has unsealed the chain's private key.
 */
export async function publicKeyOf(privateKey: PrivateKey): Promise<PublicKey> {
  try {
    return parsePublicKey(await identityToRecipient(privateKey.reveal()));
  } catch {
    // The library's error could quote the key.
    throw new Error("Cannot read the public key of a private key that is not a valid hybrid post-quantum key.");
  }
}

/**
 * {@link StreamEncryption} with the age-encryption library (typage), the reference implementation of age in
 * TypeScript. It runs on the web platform alone (web streams, Web Crypto), so the agent, the server and the browser
 * share it. Measured against the age binary in docs/adr/0002-encrypt-streams-with-the-age-library.md.
 */
export const ageStreamEncryption: StreamEncryption = {
  async generateKeyPair() {
    const identity = await generateHybridIdentity();
    return { publicKey: parsePublicKey(await identityToRecipient(identity)), privateKey: PrivateKey.parse(identity) };
  },

  async encrypt(plaintext, recipients) {
    requireWebStream(plaintext, "plaintext");
    if (recipients.length === 0) {
      throw new Error("Encrypting needs at least one recipient.");
    }
    const encrypter = new Encrypter();
    for (const recipient of recipients) {
      // Checked again here: a caller outside TypeScript could pass any string as a PublicKey.
      encrypter.addRecipient(parsePublicKey(recipient));
    }
    return encrypter.encrypt(plaintext);
  },

  async decrypt(ciphertext, privateKeys) {
    requireWebStream(ciphertext, "ciphertext");
    if (privateKeys.length === 0) {
      throw new Error("Decrypting needs at least one private key.");
    }
    const decrypter = new Decrypter();
    for (const privateKey of privateKeys) {
      try {
        decrypter.addIdentity(privateKey.reveal());
      } catch {
        // PrivateKey.parse decodes the key in full, so this should not happen; the library's error quotes the key.
        throw new Error("Cannot decrypt: a private key is not a valid hybrid post-quantum key.");
      }
    }
    const bounded = await withBoundedHeader(ciphertext);
    try {
      return withNeutralErrors(await decrypter.decrypt(bounded));
    } catch (error) {
      if (typeof error === "object" && error !== null && sourceErrors.has(error)) {
        throw error;
      }
      const noKey = error instanceof Error && error.message === NO_MATCH_MESSAGE;
      // eslint-disable-next-line preserve-caught-error -- the cause would quote the input of the library
      throw new Error(noKey ? NO_KEY_OPENS_IT : NOT_AN_AGE_STREAM);
    }
  },
};

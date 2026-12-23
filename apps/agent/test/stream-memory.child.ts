// Started by stream-memory.test.ts, in a Node.js process with a small heap: encrypts then decrypts a stream of the
// given size, as the agent will with the output of a backup tool, and reports what it saw and the most memory it
// held. Run by Node.js itself, which strips the types: it imports the built core (pnpm -w turbo run build).
import { createHash } from "node:crypto";
import { Readable } from "node:stream";

import { ageStreamEncryption } from "@pitrus/core";

const size = Number(process.argv[2]);
if (!Number.isSafeInteger(size) || size <= 0) {
  throw new Error("Usage: node stream-memory.child.ts <size in bytes>");
}

// A source like the standard output of a child process: a Node.js stream of fresh buffers of 64 KiB.
const BLOCK = 64 * 1024;
const sent = createHash("sha256");
function* blocks(): Generator<Buffer> {
  for (let offset = 0; offset < size; offset += BLOCK) {
    const block = Buffer.alloc(Math.min(BLOCK, size - offset), offset / BLOCK);
    sent.update(block);
    yield block;
  }
}

const { publicKey, privateKey } = await ageStreamEncryption.generateKeyPair();
const plaintext = Readable.toWeb(Readable.from(blocks(), { objectMode: false })) as ReadableStream<Uint8Array>;
const ciphertext = await ageStreamEncryption.encrypt(plaintext, [publicKey]);
const decrypted = await ageStreamEncryption.decrypt(ciphertext, [privateKey]);

const received = createHash("sha256");
let bytes = 0;
for await (const chunk of decrypted) {
  received.update(chunk);
  bytes += chunk.length;
}

process.stdout.write(
  JSON.stringify({
    bytes,
    sameContent: received.digest("hex") === sent.digest("hex"),
    // maxRSS is in kibibytes.
    maxResidentBytes: process.resourceUsage().maxRSS * 1024,
  }),
);

// Started by encryption.ts: encrypts or decrypts its standard input to its standard output with the library, as the
// agent will with the output of a backup tool. Run by Node.js itself, which strips the types: it imports the built
// core.
//   node encryption-worker.ts encrypt <public key>
//   node encryption-worker.ts decrypt <file of the private key>
import { readFile } from "node:fs/promises";
import { Readable, Writable } from "node:stream";

import { ageStreamEncryption, parsePublicKey, PrivateKey } from "@pitrus/core";

const [mode, key] = process.argv.slice(2);
if (key === undefined || (mode !== "encrypt" && mode !== "decrypt")) {
  throw new Error("Usage: node encryption-worker.ts encrypt <public key> | decrypt <file of the private key>");
}

const input = Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>;
const output =
  mode === "encrypt"
    ? await ageStreamEncryption.encrypt(input, [parsePublicKey(key)])
    : await ageStreamEncryption.decrypt(input, [PrivateKey.parse((await readFile(key, "utf8")).trim())]);
await output.pipeTo(Writable.toWeb(process.stdout) as WritableStream<Uint8Array>);

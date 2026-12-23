// The library and the age binary, with hybrid post-quantum keys: each one decrypts what the other encrypts, with the
// keys of either. A person who holds the master key can then open the backups with age alone, and the age of an
// image can stand in for the library. This test never skips: without age 1.3 or later in the PATH, it fails
// (Prerequisites in CONTRIBUTING.md).
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ageStreamEncryption as library } from "./age-stream-encryption.js";
import { type KeyPair, parsePublicKey, PrivateKey } from "./keys.js";
import { bytesOf, patternedBytes, streamOf } from "./streams.test-support.js";

interface Result {
  readonly code: number | null;
  readonly stdout: Uint8Array;
  readonly stderr: string;
}

/** Runs a command with the given standard input, and collects its output. */
function run(command: string, args: readonly string[], input: Uint8Array = new Uint8Array()): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code, stdout: new Uint8Array(Buffer.concat(stdout)), stderr: Buffer.concat(stderr).toString("utf8") });
    });
    // A command that refuses its input can exit before reading all of it: its exit code tells the failure, not the
    // broken pipe.
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") {
        reject(error);
      }
    });
    child.stdin.end(input);
  });
}

async function succeed(command: string, args: readonly string[], input?: Uint8Array): Promise<Uint8Array> {
  const result = await run(command, args, input);
  if (result.code !== 0) {
    throw new Error(`${command} exited with ${String(result.code)}: ${result.stderr}`);
  }
  return result.stdout;
}

/** Checks that age is installed, at version 1.3 or later: the first one with hybrid post-quantum keys. */
async function checkAgeVersion(): Promise<void> {
  let version: string;
  try {
    version = new TextDecoder().decode(await succeed("age", ["--version"])).trim();
  } catch (error) {
    throw new Error("age is not installed: see Prerequisites in CONTRIBUTING.md.", { cause: error });
  }
  const match = /^v?(\d+)\.(\d+)\./u.exec(version);
  const major = Number(match?.[1] ?? 0);
  const minor = Number(match?.[2] ?? 0);
  if (major < 1 || (major === 1 && minor < 3)) {
    throw new Error(`age ${version} is too old: hybrid post-quantum keys need age 1.3.0 or later.`);
  }
}

let folder = "";
let identityFiles = 0;

/** Writes a private key to a file of its own, readable by its owner only, for `age -i`. */
async function identityFile(privateKey: PrivateKey): Promise<string> {
  identityFiles += 1;
  const path = join(folder, `identity-${String(identityFiles)}.txt`);
  await writeFile(path, `${privateKey.reveal()}\n`, { mode: 0o600 });
  return path;
}

/** A key pair made by age-keygen. */
async function binaryKeyPair(): Promise<KeyPair> {
  // age-keygen writes the key pair as comments and the private key; -y derives the public key from it. -pq asks
  // for a hybrid key: the default of age 1.4, an option of age 1.3.
  const generated = new TextDecoder().decode(await succeed("age-keygen", ["-pq"]));
  const privateKeyText = generated.split("\n").find((line) => line.startsWith("AGE-SECRET-KEY-"));
  if (privateKeyText === undefined) {
    throw new Error("age-keygen wrote no private key.");
  }
  const publicKeyText = new TextDecoder().decode(await succeed("age-keygen", ["-y"], Buffer.from(generated))).trim();
  return { publicKey: parsePublicKey(publicKeyText), privateKey: PrivateKey.parse(privateKeyText) };
}

const binary = {
  async encrypt(plaintext: Uint8Array, { publicKey }: KeyPair): Promise<Uint8Array> {
    return succeed("age", ["--encrypt", "--recipient", publicKey], plaintext);
  },
  async decrypt(ciphertext: Uint8Array, { privateKey }: KeyPair): Promise<Uint8Array> {
    return succeed("age", ["--decrypt", "--identity", await identityFile(privateKey)], ciphertext);
  },
};

const lib = {
  async encrypt(plaintext: Uint8Array, { publicKey }: KeyPair): Promise<Uint8Array> {
    return bytesOf(await library.encrypt(streamOf(plaintext, 16 * 1024), [publicKey]));
  },
  async decrypt(ciphertext: Uint8Array, { privateKey }: KeyPair): Promise<Uint8Array> {
    return bytesOf(await library.decrypt(streamOf(ciphertext, 16 * 1024), [privateKey]));
  },
};

const tools = { library: lib, binary };
const keyMakers = { library: () => library.generateKeyPair(), "age-keygen": binaryKeyPair };

beforeAll(async () => {
  await checkAgeVersion();
  folder = await mkdtemp(join(tmpdir(), "pitrus-age-"));
});

afterAll(async () => {
  if (folder !== "") {
    await rm(folder, { recursive: true, force: true });
  }
});

describe("the library and the age binary", () => {
  const cases = (["library", "age-keygen"] as const).flatMap((keys) =>
    (
      [
        ["library", "binary"],
        ["binary", "library"],
      ] as const
    ).map(([encrypter, decrypter]) => ({ keys, encrypter, decrypter })),
  );

  it.each(cases)("$decrypter decrypts what $encrypter encrypts, with keys made by $keys", async (c) => {
    const keyPair = await keyMakers[c.keys]();
    // Several chunks of 64 KiB and a partial one.
    const plaintext = patternedBytes(5 * 64 * 1024 + 4321);
    const ciphertext = await tools[c.encrypter].encrypt(plaintext, keyPair);
    expect(new TextDecoder("latin1").decode(ciphertext.subarray(0, 40))).toMatch(
      /^age-encryption\.org\/v1\n-> mlkem768x25519 /u,
    );
    expect(await tools[c.decrypter].decrypt(ciphertext, keyPair)).toEqual(plaintext);
  });

  it("the binary refuses what the library encrypted for another key", async () => {
    const recipient = await library.generateKeyPair();
    const other = await library.generateKeyPair();
    const ciphertext = await lib.encrypt(patternedBytes(1000), recipient);
    const result = await run("age", ["--decrypt", "--identity", await identityFile(other.privateKey)], ciphertext);
    expect(result.code).not.toBe(0);
  });
});

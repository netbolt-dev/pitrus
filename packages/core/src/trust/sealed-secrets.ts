// Secrets sealed to an account key (docs/adr/0011, docs/adr/0027): the master private key, the platform API key and
// the signing key of each agent, each in an age file encrypted to the hybrid public key of one administrator, in
// base64url. The browser seals and opens them; the server keeps them, and checks nothing inside.

import { base64urlnopad } from "@scure/base";

import { ageStreamEncryption } from "../encryption/age-stream-encryption.js";
import type { PrivateKey, PublicKey } from "../encryption/keys.js";
import type { AgentId } from "../repository/layout.js";

/** The secrets of an installation, one of each: the master private key, the platform API key. */
export type InstallationSecretUsage = "master-key" | "platform-key";

/** What a sealed secret is: one of the installation's, or the signing key of an agent. */
export type SecretUsage = InstallationSecretUsage | "agent-signing-key";

/** What a sealed secret is bound to, inside its encryption: the installation, its use, and its agent if it has one. */
export type SecretLabel =
  | { readonly installationId: string; readonly usage: InstallationSecretUsage }
  | { readonly installationId: string; readonly usage: "agent-signing-key"; readonly agent: AgentId };

/** A secret that opens, but whose label is not the one expected: moved from another use, agent or installation. */
export class MislabeledSecretError extends Error {
  constructor() {
    super("The sealed secret is not of the expected use or installation.");
    this.name = "MislabeledSecretError";
  }
}

function prefix(label: SecretLabel): string {
  const agent = label.usage === "agent-signing-key" ? `${label.agent}\n` : "";
  return `pitrus sealed secret v1\n${label.installationId}\n${label.usage}\n${agent}`;
}

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
    length += value.length;
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
    chunk.fill(0);
  }
  return bytes;
}

/**
 * Seals a secret text to an account's public key, labeled with its use, its installation and its agent: a copy of the
 * master key put in the place of the platform key's, or one agent's key in the place of another's, opens, but is
 * refused for what it says it is.
 */
export async function sealSecret(text: string, publicKey: PublicKey, label: SecretLabel): Promise<string> {
  const plaintext = new TextEncoder().encode(prefix(label) + text);
  try {
    return base64urlnopad.encode(await readAll(await ageStreamEncryption.encrypt(streamOf(plaintext), [publicKey])));
  } finally {
    plaintext.fill(0);
  }
}

/**
 * Opens a secret sealed to an account key, for the use, installation and agent expected.
 *
 * @throws {MislabeledSecretError} If its label is another.
 * @throws If the account's private key does not open it, or it is damaged.
 */
export async function openSecret(sealed: string, privateKey: PrivateKey, label: SecretLabel): Promise<string> {
  const bytes = await readAll(await ageStreamEncryption.decrypt(streamOf(base64urlnopad.decode(sealed)), [privateKey]));
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const expected = prefix(label);
    if (!text.startsWith(expected)) {
      throw new MislabeledSecretError();
    }
    return text.slice(expected.length);
  } finally {
    bytes.fill(0);
  }
}

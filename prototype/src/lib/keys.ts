// The master key pair, held by the interface (here, this machine's .env): the
// agents only get its public half, and the private half never reaches a server.
// age X25519 keys, which the age 1.2 command line of the agent's images reads.

import { Decrypter, generateX25519Identity, identityToRecipient } from "age-encryption";
import { saveEnv } from "./settings.js";

const MASTER = "WALBACK_MASTER_IDENTITY";

export async function masterRecipient(): Promise<string> {
  let identity = process.env[MASTER];
  if (!identity) {
    identity = await generateX25519Identity();
    saveEnv(MASTER, identity);
    console.log(`master key generated and kept in .env as ${MASTER}: copy it somewhere safe, off the server`);
  }
  return identityToRecipient(identity);
}

// Opens a chain key sealed by the agent with the master public key, and returns
// the chain's private key (the AGE-SECRET-KEY line of the age-keygen output).
export async function unsealChainKey(sealed: Uint8Array): Promise<string> {
  const identity = process.env[MASTER];
  if (!identity) throw new Error(`${MASTER} is missing from .env: without it, nothing can be restored`);
  const decrypter = new Decrypter();
  decrypter.addIdentity(identity);
  const text = await decrypter.decrypt(sealed, "text");
  const key = text.split("\n").find((line) => line.startsWith("AGE-SECRET-KEY-1"));
  if (!key) throw new Error("the sealed chain key holds no age private key");
  return key.trim();
}

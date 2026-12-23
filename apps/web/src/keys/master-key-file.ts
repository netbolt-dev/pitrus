// The master key file the administrator downloads at the first visit and provides at each restore when Pitrus does
// not keep it: the text of an age identity file, as age-keygen writes it, so that the age tool reads it as it is.
// Pure functions, which belong to the core: they move there once the core is free (step S06 of the v1 plan).

import { type KeyPair, PrivateKey, type PublicKey, publicKeyOf } from "@pitrus/core";

/** Why a provided master key is refused. The names are error codes of the interface. */
export type MasterKeyRefusal = "not_a_key" | "not_hybrid_key" | "wrong_master_key";

export class MasterKeyRefused extends Error {
  constructor(readonly reason: MasterKeyRefusal) {
    super(`The master key is refused: ${reason}.`);
  }
}

/** The text of the file: two comment lines, as age-keygen writes them, then the private key. */
export function masterKeyFile(pair: KeyPair, created: Date): string {
  const at = created.toISOString().replace(/\.\d{3}Z$/u, "Z");
  return `# created: ${at}\n# public key: ${pair.publicKey}\n${pair.privateKey.reveal()}\n`;
}

/** The name the file is saved under. */
export function masterKeyFileName(host: string, shortFingerprint: string): string {
  const safe = host.replace(/[^A-Za-z0-9.-]/gu, "-");
  return `pitrus-master-key-${safe}-${shortFingerprint}.txt`;
}

/**
 * Reads the master key from the text of its file, or from the key pasted alone, and checks it is the installation's.
 * Without `expected`, on an installation that has none yet, it checks only that the text holds a hybrid key.
 *
 * @throws {MasterKeyRefused} If the text holds no age private key; if it holds an older X25519 key, which is not
 *   post-quantum; or if its public key is not the installation's. No message quotes the text.
 */
export async function readMasterKey(text: string, expected?: PublicKey): Promise<PrivateKey> {
  const candidates = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  const line = candidates.find((candidate) => candidate.toUpperCase().startsWith("AGE-SECRET-KEY-"));
  if (line === undefined) {
    throw new MasterKeyRefused("not_a_key");
  }
  if (!line.toUpperCase().startsWith("AGE-SECRET-KEY-PQ-")) {
    throw new MasterKeyRefused("not_hybrid_key");
  }
  let key: PrivateKey;
  try {
    key = PrivateKey.parse(line);
  } catch {
    throw new MasterKeyRefused("not_a_key");
  }
  if (expected !== undefined && (await publicKeyOf(key)) !== expected) {
    throw new MasterKeyRefused("wrong_master_key");
  }
  return key;
}

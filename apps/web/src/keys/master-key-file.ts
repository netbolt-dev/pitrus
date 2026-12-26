// The rescue file the administrator downloads at the first visit, and provides at each restore when Pitrus does not
// keep the master key: the text of an age identity file, as age-keygen writes it, so that the age tool reads it as it
// is. The recovery codes of the account stand in it too, in its comments (docs/adr/0054).
// Pure functions, which belong to the core: they move there once the core is free (step S06 of the v1 plan).

import { type KeyPair, PrivateKey, type PublicKey, publicKeyOf } from "@pitrus/core";

/** Why a provided master key is refused. The names are error codes of the interface. */
export type MasterKeyRefusal = "not_a_key" | "not_hybrid_key" | "wrong_master_key";

export class MasterKeyRefused extends Error {
  constructor(readonly reason: MasterKeyRefusal) {
    super(`The master key is refused: ${reason}.`);
  }
}

/** What the rescue file says of each of its parts, in the language of the interface, a sentence each. */
export interface RescueFileWords {
  /** What the file is, and where to keep it. */
  readonly intro: string;
  readonly codes: string;
  readonly masterKey: string;
}

/**
 * The text of the file: what it is, the recovery codes, then the master key as age-keygen writes it. All but the key
 * is in comments, which the age tool and {@link readMasterKey} skip.
 */
export function rescueFile(pair: KeyPair, codes: readonly string[], created: Date, words: RescueFileWords): string {
  const at = created.toISOString().replace(/\.\d{3}Z$/u, "Z");
  const comments = [
    words.intro,
    "",
    words.codes,
    ...codes.map((code) => `  ${code}`),
    "",
    words.masterKey,
    `created: ${at}`,
    `public key: ${pair.publicKey}`,
  ];
  // A line break in a sentence would leave the comment, and the age tool would refuse the file.
  const lines = comments.map((line) => `# ${line.replace(/\s*[\r\n]+\s*/gu, " ")}`.trimEnd());
  return `${lines.join("\n")}\n${pair.privateKey.reveal()}\n`;
}

/** The name the file is saved under. */
export function rescueFileName(host: string, shortFingerprint: string): string {
  const safe = host.replace(/[^A-Za-z0-9.-]/gu, "-");
  return `pitrus-rescue-${safe}-${shortFingerprint}.txt`;
}

/** A recovery code alone on its line, as Pitrus writes it: in the comments of a rescue file, or in a file of codes. */
const CODE_LINE = /^#?\s*([0-9A-Z]{4}(?:-[0-9A-Z]{4}){3})\s*$/u;

/** The recovery codes a file holds, which may leave this browser, unlike the key beside them. */
export function recoveryCodesIn(text: string): string[] {
  return text.split(/\r?\n/u).flatMap((line) => CODE_LINE.exec(line)?.[1] ?? []);
}

/** The address of the Pitrus a file was made for, as its first sentence names it. */
export function addressIn(text: string): string | undefined {
  const [address] = /https?:\/\/[^\s)]+/u.exec(text) ?? [];
  return address;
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

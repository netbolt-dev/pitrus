// The fingerprint of a public key (docs/adr/0011): what two administrators compare, out of band, before one shares
// the keys with the other's account key, and what names the master key file. SHA-256 of the key's text.

import { utf8 } from "./encoding.js";

async function digest(publicKey: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(publicKey)));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** 80 bits, in five groups of four hexadecimal digits, to read aloud: `3f2a 91c0 ...`. */
export async function fingerprint(publicKey: string): Promise<string> {
  return ((await digest(publicKey)).slice(0, 20).match(/.{4}/gu) ?? []).join(" ");
}

/** 32 bits, for a file name. */
export async function shortFingerprint(publicKey: string): Promise<string> {
  return (await digest(publicKey)).slice(0, 8);
}

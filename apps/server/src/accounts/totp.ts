// The TOTP codes asked after a password (docs/adr/0057): RFC 6238 with the settings every application reads, SHA-1,
// six digits and steps of thirty seconds. SHA-1 is no weakness here: HMAC does not rest on its resistance to
// collisions, and several applications ignore any other choice.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const STEP_SECONDS = 30;
const DIGITS = 6;
/** 160 bits, as RFC 4226 recommends. */
const SECRET_BYTES = 20;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** A new secret, in base32: what an application reads, by the QR code or typed. */
export function newTotpSecret(): string {
  let text = "";
  let bits = 0;
  let held = 0;
  for (const byte of randomBytes(SECRET_BYTES)) {
    held = (held << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += ALPHABET.charAt((held >> bits) & 31);
    }
    held &= (1 << bits) - 1;
  }
  return text;
}

function bytesOf(secret: string): Buffer {
  const bytes: number[] = [];
  let bits = 0;
  let held = 0;
  for (const character of secret) {
    held = (held << 5) | ALPHABET.indexOf(character);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((held >> bits) & 255);
    }
    held &= (1 << bits) - 1;
  }
  return Buffer.from(bytes);
}

export function totpStep(now: Date): number {
  return Math.floor(now.getTime() / 1000 / STEP_SECONDS);
}

/** The code of one step (RFC 4226, section 5.3). */
export function totpCode(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", bytesOf(secret)).update(counter).digest();
  const offset = digest.readUInt8(digest.length - 1) & 15;
  const number = (digest.readUInt32BE(offset) & 0x7fffffff) % 10 ** DIGITS;
  return String(number).padStart(DIGITS, "0");
}

/**
 * The step whose code this is, among the current one and the one on each side, later than the last one accepted:
 * undefined for a wrong code, and `used` for one accepted before, or older than it. Compares the three in any case.
 */
export function matchingStep(secret: string, code: string, now: Date, lastStep: number): number | "used" | undefined {
  const given = Buffer.from(code.padEnd(DIGITS).slice(0, DIGITS), "utf8");
  const current = totpStep(now);
  let matched: number | undefined;
  let used = false;
  for (const step of [current - 1, current, current + 1]) {
    const expected = Buffer.from(totpCode(secret, step), "utf8");
    if (given.length === expected.length && timingSafeEqual(given, expected)) {
      if (step > lastStep) matched ??= step;
      else used = true;
    }
  }
  return matched ?? (used ? "used" : undefined);
}

/** The address an application reads in the QR code: the account under the name of Pitrus and of the server. */
export function totpAddress(secret: string, accountName: string, host: string): string {
  const issuer = `Pitrus (${host})`;
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}`;
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${String(DIGITS)}&period=${String(STEP_SECONDS)}`;
}

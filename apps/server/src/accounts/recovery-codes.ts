import { randomInt } from "node:crypto";

import { hashToken } from "../tokens.js";

/** How many recovery codes an account gets, each usable once. */
export const RECOVERY_CODE_COUNT = 10;

// Crockford's base32: no I, L, O or U, which people misread. 16 characters carry 80 bits.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const LENGTH = 16;
const GROUP = 4;
const SHAPE = new RegExp(`^[${ALPHABET}]{${String(LENGTH)}}$`, "u");

/** A new recovery code, such as 7K3M-Q9TB-2HXA-W5RD. */
export function newRecoveryCode(): string {
  let code = "";
  for (let index = 0; index < LENGTH; index++) {
    if (index > 0 && index % GROUP === 0) {
      code += "-";
    }
    code += ALPHABET.charAt(randomInt(ALPHABET.length));
  }
  return code;
}

/** A code as typed: case, spaces and dashes do not matter, and the letters people confuse with digits are read as them. */
export function normalizeRecoveryCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/gu, "").replace(/O/gu, "0").replace(/[IL]/gu, "1");
}

/** What the database keeps of a code. */
export function hashRecoveryCode(input: string): string {
  return hashToken(`recovery-code:${normalizeRecoveryCode(input)}`);
}

/** Whether the input can be a recovery code at all, before looking it up. */
export function isRecoveryCodeShaped(input: string): boolean {
  return SHAPE.test(normalizeRecoveryCode(input));
}

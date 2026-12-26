import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";

import { qrCode } from "./qr.js";

/** The code as rows of 1 (dark) and 0, and its fingerprint. */
function digest(grid: boolean[][]): string {
  const rows = grid.map((row) => row.map((dark) => (dark ? "1" : "0")).join(""));
  return bytesToHex(sha256(utf8ToBytes(rows.join("\n")))).slice(0, 16);
}

// Each of these codes was drawn as an image and read back by the decoder of macOS (Vision), text for text: a change of
// the encoder that keeps them draws codes a phone reads.
describe("qrCode", () => {
  it.each([
    ["a short text", "Pitrus", 21, "f562230fbfb183bd"],
    ["letters outside ASCII", "été à Málaga", 25, "150916e221698526"],
    [
      "the address of a TOTP",
      "otpauth://totp/Pitrus:Zo%C3%A9?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Pitrus&algorithm=SHA1&digits=6&period=30",
      45,
      "3845491813bb31c2",
    ],
    ["blocks of two lengths", "Pitrus ".repeat(40), 65, "8c7e88320a01ea5e"],
    ["the largest size", "Pitrus ".repeat(330), 177, "2ed48ad45b7b17c1"],
  ])("draws %s", (_name, text, size, expected) => {
    const grid = qrCode(text);
    expect(grid).toHaveLength(size);
    expect(grid.every((row) => row.length === size)).toBe(true);
    expect(digest(grid)).toBe(expected);
  });

  it("refuses a text longer than a code holds", () => {
    expect(() => qrCode("a".repeat(2332))).toThrow();
  });
});

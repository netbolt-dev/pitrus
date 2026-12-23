import { describe, expect, it } from "vitest";

import { hashRecoveryCode, isRecoveryCodeShaped, newRecoveryCode, normalizeRecoveryCode } from "./recovery-codes.js";

describe("recovery codes", () => {
  it("are four groups of four characters of Crockford's base32", () => {
    for (let index = 0; index < 100; index++) {
      expect(newRecoveryCode()).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/u);
    }
  });

  it("differ from one another", () => {
    const codes = new Set(Array.from({ length: 1000 }, newRecoveryCode));
    expect(codes.size).toBe(1000);
  });

  it("read the same whatever the case, spaces and dashes, and the letters taken for digits", () => {
    expect(normalizeRecoveryCode(" 7k3m-q9tb 2hxa-w5rd ")).toBe("7K3MQ9TB2HXAW5RD");
    expect(normalizeRecoveryCode("O1IL")).toBe("0111");
    expect(hashRecoveryCode("7k3m q9tb 2hxa w5rd")).toBe(hashRecoveryCode("7K3M-Q9TB-2HXA-W5RD"));
  });

  it("are recognized by their shape before any lookup", () => {
    expect(isRecoveryCodeShaped(newRecoveryCode())).toBe(true);
    expect(isRecoveryCodeShaped("7K3M-Q9TB-2HXA")).toBe(false);
    expect(isRecoveryCodeShaped("7K3M-Q9TB-2HXA-W5R!")).toBe(false);
  });

  it("are stored as a hash that does not hold them", () => {
    const code = newRecoveryCode();
    expect(hashRecoveryCode(code)).toMatch(/^[0-9a-f]{64}$/u);
    expect(hashRecoveryCode(code)).not.toContain(normalizeRecoveryCode(code));
  });
});

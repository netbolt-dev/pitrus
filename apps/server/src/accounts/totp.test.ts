import { describe, expect, it } from "vitest";

import { matchingStep, newTotpSecret, totpAddress, totpCode, totpStep } from "./totp.js";

/** The key of the test vectors of RFC 6238 for SHA-1: the text 12345678901234567890, in base32. */
const VECTOR = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; // gitleaks:allow

const at = (seconds: number) => new Date(seconds * 1000);

describe("a TOTP code", () => {
  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20000000000, "353130"],
  ])("is the one of RFC 6238 at %i seconds", (seconds, code) => {
    expect(totpCode(VECTOR, totpStep(at(seconds)))).toBe(code);
  });

  it("is accepted one step early or late, and no further", () => {
    const now = at(1111111111);
    const step = totpStep(now);
    for (const near of [step - 1, step, step + 1]) {
      expect(matchingStep(VECTOR, totpCode(VECTOR, near), now, 0)).toBe(near);
    }
    for (const far of [step - 2, step + 2]) {
      expect(matchingStep(VECTOR, totpCode(VECTOR, far), now, 0)).toBeUndefined();
    }
  });

  it("is refused once its step, or a later one, was accepted", () => {
    const now = at(1111111111);
    const step = totpStep(now);
    expect(matchingStep(VECTOR, totpCode(VECTOR, step), now, step)).toBeUndefined();
    expect(matchingStep(VECTOR, totpCode(VECTOR, step - 1), now, step)).toBeUndefined();
    expect(matchingStep(VECTOR, totpCode(VECTOR, step + 1), now, step)).toBe(step + 1);
  });

  it("comes from a secret of 160 bits, different each time, that an address carries to the application", () => {
    const secret = newTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/u);
    expect(newTotpSecret()).not.toBe(secret);
    const address = new URL(totpAddress(secret, "Ada Lovelace: chief", "pitrus.example.test"));
    expect(address.protocol).toBe("otpauth:");
    expect(decodeURIComponent(address.pathname)).toContain("Pitrus (pitrus.example.test):Ada Lovelace: chief");
    expect(Object.fromEntries(address.searchParams)).toEqual({
      secret,
      issuer: "Pitrus (pitrus.example.test)",
      algorithm: "SHA1",
      digits: "6",
      period: "30",
    });
  });
});

import { describe, expect, it } from "vitest";

import { chosenSignIn, nextStep, totpAt } from "./sign-in.js";

describe("the way in of a trial", () => {
  it("is a passkey, or the password and its TOTP when asked", () => {
    expect(chosenSignIn({})).toBe("passkey");
    expect(chosenSignIn({ PITRUS_LIVE_SIGN_IN: "" })).toBe("passkey");
    expect(chosenSignIn({ PITRUS_LIVE_SIGN_IN: "totp" })).toBe("totp");
    expect(() => chosenSignIn({ PITRUS_LIVE_SIGN_IN: "email" })).toThrow("passkey or totp, not email");
  });
});

describe("the codes of the phone", () => {
  it("are those of RFC 6238, in six digits", () => {
    // Appendix B: its public example, "12345678901234567890" in base 32, at 59, 1111111109 and 20000000000 seconds.
    const example = "GEZDGNBVGY3TQOJQ".repeat(2);
    expect([59, 1_111_111_109, 20_000_000_000].map((seconds) => totpAt(example, Math.floor(seconds / 30)))).toEqual([
      "287082",
      "081804",
      "353130",
    ]);
  });

  it("serve once each, the next one given early, and no later one", () => {
    const now = 1000 * 30_000 + 12_000;
    expect(nextStep(0, now)).toBe(1000);
    expect(nextStep(1000, now)).toBe(1001);
    expect(nextStep(1001, now)).toBeUndefined();
    expect(nextStep(1001, now + 30_000)).toBe(1002);
  });
});

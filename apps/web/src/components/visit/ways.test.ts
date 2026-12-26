import { describe, expect, it } from "vitest";

import { passkeyName, wayOptions, waysOf, weakestOf } from "./ways.js";

const t = (key: string, values?: Record<string, string | number>) =>
  values === undefined ? key : `${key} ${JSON.stringify(values)}`;

describe("the ways in of an account", () => {
  it("are worth the weakest one", () => {
    expect(weakestOf({ passkeys: 2, password: false, totp: false })).toBe("passkey");
    expect(weakestOf({ passkeys: 1, password: true, totp: true })).toBe("totp");
    expect(weakestOf({ passkeys: 3, password: true, totp: false })).toBe("password");
    expect(weakestOf({ passkeys: 0, password: false, totp: false })).toBeUndefined();
  });

  it("are listed from the strongest, a password with a TOTP counted once", () => {
    expect(waysOf({ passkeys: 1, password: true, totp: true })).toEqual(["passkey", "totp"]);
    expect(waysOf({ passkeys: 0, password: true, totp: false })).toEqual(["password"]);
  });
});

describe("the ways in to choose from", () => {
  it("advise the passkey alone, and mark the password alone as weak", () => {
    const options = wayOptions(t);
    expect(options.filter(({ note }) => note !== undefined).map(({ value }) => value)).toEqual(["passkey"]);
    expect(options.filter(({ aside }) => aside?.tone === "err").map(({ value }) => value)).toEqual(["password"]);
  });
});

describe("the name of a passkey", () => {
  it("is the device it was made on, when Pitrus knows it", () => {
    expect(passkeyName(t, { device: "android" })).toBe('security.ways.passkeyOn {"device":"Android"}');
    expect(passkeyName(t, { device: null })).toBe("security.ways.passkey");
  });
});

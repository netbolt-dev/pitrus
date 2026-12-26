import { parseVerifyingKey, PASSWORD_COSTS, passwordMessage, verifySignature } from "@pitrus/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fromBase64url, randomBytes, toBase64url, utf8 } from "./encoding.js";
import type { PasswordOptions } from "../api.js";
import { answerWithPassword, makePassword } from "./password.js";
import { type Argon2Kdf, open } from "./sealing.js";

const PASSWORD = "seven lanterns over the quay";
const ORIGIN = "https://pitrus.example.test";
const ACCOUNT = { installationId: "installation-one", accountId: "account-ada" };
const SECRET = utf8("AGE-SECRET-KEY-PQ-1 the account private key, as its text");
/** The costs of Pitrus, which one test runs. */
const REAL = { t: 3, m: 64 * 1024, p: 4 };

/** Costs far below the real ones for the others, so that they do not wait on Argon2id. */
vi.mock("@pitrus/core", async (load) => ({
  ...(await load<typeof import("@pitrus/core")>()),
  PASSWORD_COSTS: { t: 2, m: 64, p: 2 },
}));

/** What a server asks to answer with. */
function asked(kdf: Partial<Argon2Kdf> = {}): PasswordOptions {
  return {
    kdf: { name: "argon2id", salt: toBase64url(randomBytes(16)), ...PASSWORD_COSTS, ...kdf },
    installationId: ACCOUNT.installationId,
    challenge: toBase64url(randomBytes(32)),
  };
}

beforeEach(() => {
  vi.stubGlobal("location", { origin: ORIGIN });
});

describe("a new password", () => {
  it("opens the copy of the account key it comes with, and nothing of it leaves", async () => {
    const made = await makePassword(PASSWORD, SECRET, ACCOUNT);
    const context = { ...ACCOUNT, protectorId: "passphrase" };
    expect(await open(made.sealed, { passphrase: PASSWORD }, context)).toEqual(SECRET);
    expect(made.sealed.kdf).toEqual({ name: "argon2id", ...PASSWORD_COSTS, salt: made.password.salt });
    expect(Object.keys(made.password).sort()).toEqual(["m", "p", "salt", "t", "verifyingKey"]);
    expect(JSON.stringify(made)).not.toContain("lanterns");
  });
});

describe("the answer to a challenge", () => {
  // Computed by Node.js and OpenSSL alone (argon2Sync, hkdfSync, then an Ed25519 signature) from docs/adr/0057, for the
  // salt of the bytes 0, 1, ..., 15 and the costs of Pitrus: made up for this test, it protects nothing.
  const VECTOR = {
    password: "Caf\u00e9 sous la pluie",
    options: {
      kdf: { name: "argon2id", salt: "AAECAwQFBgcICQoLDA0ODw", ...REAL },
      installationId: ACCOUNT.installationId,
      challenge: "challenge-one",
    },
    signature: "-cTyG6nScwhF0O1eBOUVQcIkpHM_Q65aadES5ozvbYTYjWUVqL67ELxu2hjtH481NvHAm8sHPYsPnRhGwteTAg", // gitleaks:allow
  } as const;

  it("is what docs/adr/0057 says, whatever the Unicode form the password is typed in", async () => {
    const typed = VECTOR.password.normalize("NFD");
    expect(typed).not.toBe(VECTOR.password);
    const { signature, stretched } = await answerWithPassword(typed, "sign-in", VECTOR.options);
    expect(signature).toBe(VECTOR.signature);
    expect(stretched.kdf).toEqual(VECTOR.options.kdf);
  }, 30_000);

  it("keeps the costs of ADR 0011", async () => {
    const { PASSWORD_COSTS: shipped } = await vi.importActual<typeof import("@pitrus/core")>("@pitrus/core");
    expect(shipped).toEqual(REAL);
  });

  it("is checked by the key the server keeps, for this use, this page and this challenge only", async () => {
    const { password } = await makePassword(PASSWORD, SECRET, ACCOUNT);
    const { salt, t, m, p, verifyingKey } = password;
    const options = asked({ salt, t, m, p });
    const right = await answerWithPassword(PASSWORD, "confirmation", options);
    const wrong = await answerWithPassword("seven lanterns under the quay", "confirmation", options);
    const { installationId, challenge } = options;
    const expected = { use: "confirmation" as const, origin: ORIGIN, installationId, challenge };
    const checks = (signature: string, changes: Partial<typeof expected> | { use: "sign-in" } = {}) =>
      verifySignature(
        parseVerifyingKey(verifyingKey),
        passwordMessage({ ...expected, ...changes }),
        fromBase64url(signature),
      );
    expect(checks(right.signature)).toBe(true);
    expect(checks(wrong.signature)).toBe(false);
    expect(checks(right.signature, { use: "sign-in" })).toBe(false);
    expect(checks(right.signature, { origin: "https://elsewhere.example.test" })).toBe(false);
    expect(checks(right.signature, { installationId: "installation-two" })).toBe(false);
    expect(checks(right.signature, { challenge: "another" })).toBe(false);
  });

  it.each([
    ["fewer passes", { t: 1 }],
    ["less memory", { m: 32 }],
    ["fewer lanes", { p: 1 }],
    ["more memory than a browser should give", { m: 2 * 1024 * 1024 }],
    ["more passes than a browser should make", { t: 100 }],
    ["no number", { t: Number.NaN }],
    ["another function", { name: "scrypt" as "argon2id" }],
  ])("is refused to a server that asks for %s", async (_what, kdf) => {
    await expect(answerWithPassword(PASSWORD, "sign-in", asked(kdf))).rejects.toMatchObject({
      code: "password_costs_refused",
    });
  });
});

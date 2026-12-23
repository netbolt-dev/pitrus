import { describe, expect, it } from "vitest";

import { randomBytes, utf8 } from "./encoding.js";
import {
  ARGON2ID,
  isLongEnough,
  open,
  type SealContext,
  type SealedCopy,
  seal as sealFor,
  WrongOpenerError,
} from "./sealing.js";

const SECRET = utf8("AGE-SECRET-KEY-PQ-1 the account private key, as its text");
/** Costs far below the real ones, so that the tests do not wait on Argon2id; one test checks the real ones. */
const LIGHT = { t: 1, m: 64, p: 1 } as const;
const ADA: SealContext = { installationId: "installation-one", accountId: "account-ada", protectorId: "passkey-one" };
const ADA_PASSPHRASE: SealContext = { ...ADA, protectorId: "passphrase" };

function seal(secret: Uint8Array, opener: Parameters<typeof sealFor>[1], context: SealContext = ADA) {
  return sealFor(secret, opener, context, LIGHT);
}

describe("a sealed copy", () => {
  it("opens with the PRF output it was sealed with, and with no other", async () => {
    const prfOutput = randomBytes(32);
    const copy = await seal(SECRET, { prfOutput });
    expect(copy).toMatchObject({ format: "pitrus-sealed-key", version: 1, kdf: { name: "prf-hkdf-sha256" } });
    expect(await open(copy, { prfOutput }, ADA)).toEqual(SECRET);
    await expect(open(copy, { prfOutput: randomBytes(32) }, ADA)).rejects.toBeInstanceOf(WrongOpenerError);
    await expect(open(copy, { passphrase: "a passphrase of some length" }, ADA)).rejects.toBeInstanceOf(
      WrongOpenerError,
    );
  });

  it("opens with its passphrase, typed in any Unicode form, and with no other", async () => {
    const copy = await seal(SECRET, { passphrase: "Caf\u00e9 au lait sous la pluie" }, ADA_PASSPHRASE);
    expect(copy.kdf).toMatchObject({ name: "argon2id", ...LIGHT });
    expect(await open(copy, { passphrase: "Cafe\u0301 au lait sous la pluie" }, ADA_PASSPHRASE)).toEqual(SECRET);
    await expect(open(copy, { passphrase: "Cafe au lait sous la pluie" }, ADA_PASSPHRASE)).rejects.toBeInstanceOf(
      WrongOpenerError,
    );
  });

  it("uses a new salt and nonce each time, and fails to open once any part of its header changes", async () => {
    const prfOutput = randomBytes(32);
    const one = await seal(SECRET, { prfOutput });
    const two = await seal(SECRET, { prfOutput });
    expect(one.kdf.salt).not.toBe(two.kdf.salt);
    expect(one.cipher.nonce).not.toBe(two.cipher.nonce);
    expect(one.ciphertext).not.toBe(two.ciphertext);

    const swappedNonce: SealedCopy = { ...one, cipher: { ...one.cipher, nonce: two.cipher.nonce } };
    const swappedSalt: SealedCopy = { ...one, kdf: { ...one.kdf, salt: two.kdf.salt } };
    for (const altered of [swappedNonce, swappedSalt, { ...one, ciphertext: two.ciphertext }]) {
      await expect(open(altered, { prfOutput }, ADA)).rejects.toBeInstanceOf(WrongOpenerError);
    }
  });

  it("states nothing of what it seals, nor of what opens it", async () => {
    const prfOutput = randomBytes(32);
    const text = JSON.stringify(await seal(SECRET, { prfOutput }));
    expect(text).not.toContain("AGE-SECRET-KEY");
    expect(text).not.toContain(btoa(String.fromCharCode(...prfOutput)).slice(0, 12));
  });
});

describe("the context of a sealed copy", () => {
  it("binds it to its installation, account and passkey or passphrase: a copy moved elsewhere does not open", async () => {
    const prfOutput = randomBytes(32);
    const copy = await seal(SECRET, { prfOutput });
    for (const moved of [
      { ...ADA, installationId: "installation-two" },
      { ...ADA, accountId: "account-grace" },
      { ...ADA, protectorId: "passkey-two" },
    ]) {
      await expect(open(copy, { prfOutput }, moved)).rejects.toBeInstanceOf(WrongOpenerError);
    }
  });

  it("refuses two copies swapped between two accounts, even with the same opener", async () => {
    const passphrase = "the same passphrase for both";
    const grace: SealContext = { ...ADA_PASSPHRASE, accountId: "account-grace" };
    const forAda = await seal(utf8("the key of Ada"), { passphrase }, ADA_PASSPHRASE);
    const forGrace = await seal(utf8("the key of Grace"), { passphrase }, grace);
    await expect(open(forGrace, { passphrase }, ADA_PASSPHRASE)).rejects.toBeInstanceOf(WrongOpenerError);
    await expect(open(forAda, { passphrase }, grace)).rejects.toBeInstanceOf(WrongOpenerError);
  });

  it("uses the costs of RFC 9106 by default", async () => {
    const copy = await sealFor(SECRET, { passphrase: "a passphrase of some length" }, ADA_PASSPHRASE);
    expect(copy.kdf).toMatchObject({ name: "argon2id", ...ARGON2ID });
  }, 60_000);
});

describe("a passphrase", () => {
  it("has twelve characters at least", () => {
    expect(isLongEnough("eleven chars")).toBe(true);
    expect(isLongEnough("short words")).toBe(false);
    expect(isLongEnough("\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9")).toBe(false);
  });
});

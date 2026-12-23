import { inspect } from "node:util";

import { generateX25519Identity, identityToRecipient } from "age-encryption";
import { beforeAll, describe, expect, it } from "vitest";

import { ageStreamEncryption } from "./age-stream-encryption.js";
import { parsePublicKey, PrivateKey } from "./keys.js";

/** The text with its last character changed to another one of the Bech32 alphabet: the checksum no longer holds. */
function withBadChecksum(text: string): string {
  const last = text.at(-1);
  const other = last === "Q" || last === "q" ? "P" : "Q";
  return text.slice(0, -1) + (text === text.toLowerCase() ? other.toLowerCase() : other);
}

/** Calls the function, which must throw, and gives back the message and the stack of the error, causes included. */
function thrownText(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    const parts: string[] = [];
    let current: unknown = error;
    while (current instanceof Error) {
      parts.push(current.message, current.stack ?? "");
      current = current.cause;
    }
    return parts.join("\n");
  }
  throw new Error("The call did not throw.");
}

// A classic X25519 key pair, which is not hybrid.
let x25519PrivateKey = "";
let x25519PublicKey = "";
beforeAll(async () => {
  x25519PrivateKey = await generateX25519Identity();
  x25519PublicKey = await identityToRecipient(x25519PrivateKey);
});

describe("public keys", () => {
  it("accept a hybrid post-quantum key", async () => {
    const { publicKey } = await ageStreamEncryption.generateKeyPair();
    expect(parsePublicKey(publicKey)).toBe(publicKey);
    expect(publicKey).toMatch(/^age1pq1/u);
  });

  it("refuse a classic X25519 key", () => {
    expect(() => parsePublicKey(x25519PublicKey)).toThrow("Not a hybrid post-quantum public key");
  });

  it("refuse a key whose checksum is wrong, or that is cut short", async () => {
    const { publicKey } = await ageStreamEncryption.generateKeyPair();
    expect(() => parsePublicKey(withBadChecksum(publicKey))).toThrow("Not a hybrid post-quantum public key");
    expect(() => parsePublicKey(publicKey.slice(0, -10))).toThrow("Not a hybrid post-quantum public key");
  });

  it.each([
    ["a private key", "AGE-SECRET-KEY-PQ-1QQQQ"],
    ["characters outside Bech32", "age1pq1bio"],
    ["an empty text", ""],
  ])("refuse %s", (_name, text) => {
    expect(() => parsePublicKey(text)).toThrow("Not a hybrid post-quantum public key");
  });
});

describe("private keys", () => {
  it("accept a hybrid post-quantum key and give its text back", async () => {
    const { privateKey } = await ageStreamEncryption.generateKeyPair();
    expect(PrivateKey.parse(privateKey.reveal()).reveal()).toBe(privateKey.reveal());
    expect(privateKey.reveal()).toMatch(/^AGE-SECRET-KEY-PQ-1/u);
  });

  it("refuse a classic X25519 key, without quoting it", () => {
    expect(() => PrivateKey.parse(x25519PrivateKey)).toThrow(
      "Not a hybrid post-quantum private key: expected the text AGE-SECRET-KEY-PQ-1...",
    );
  });

  it.each([
    ["whose checksum is wrong", withBadChecksum],
    ["cut short", (text: string) => text.slice(0, -10)],
    ["with a character added", (text: string) => `${text.slice(0, 30)}Q${text.slice(30)}`],
  ])("refuse a key %s, without quoting it in the message or the stack", async (_name, damage) => {
    const { privateKey } = await ageStreamEncryption.generateKeyPair();
    const damaged = damage(privateKey.reveal());
    const text = thrownText(() => PrivateKey.parse(damaged));
    expect(text).toContain("Not a hybrid post-quantum private key");
    // Neither the key nor any long piece of it.
    const data = damaged.slice("AGE-SECRET-KEY-PQ-1".length);
    for (let i = 0; i + 8 <= data.length; i += 8) {
      expect(text).not.toContain(data.slice(i, i + 8));
    }
  });

  it("refuse a public key", async () => {
    const { publicKey } = await ageStreamEncryption.generateKeyPair();
    expect(() => PrivateKey.parse(publicKey)).toThrow("Not a hybrid post-quantum private key");
  });

  it("hide their text from strings, JSON, inspection and snapshots", async () => {
    const { privateKey } = await ageStreamEncryption.generateKeyPair();
    const holder = { privateKey };
    const secret = privateKey.reveal();
    for (const shown of [String(privateKey), JSON.stringify(holder), inspect(holder, { depth: 5, showHidden: true })]) {
      expect(shown).not.toContain(secret);
      expect(shown).toContain("[private key]");
    }
    expect(holder).toMatchInlineSnapshot(`
      {
        "privateKey": "[private key]",
      }
    `);
  });
});

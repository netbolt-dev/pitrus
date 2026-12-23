import { createPrivateKey, createPublicKey, hkdfSync, verify } from "node:crypto";
import { inspect } from "node:util";

import { ed25519 } from "@noble/curves/ed25519.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { bech32 } from "@scure/base";
import { describe, expect, it } from "vitest";

import { ageStreamEncryption } from "../encryption/age-stream-encryption.js";
import { PrivateKey } from "../encryption/keys.js";
import { RepositoryError } from "../repository/errors.js";
import { agentId } from "../repository/layout.js";
import { at } from "../repository/repository.test-support.js";
import { Secret } from "../seams/values.js";
import {
  CERTIFICATION_KEY_LABEL,
  certifyAgent,
  deriveCertificationKey,
  readAgentCertificate,
} from "./certification.js";
import { parseVerifyingKey, SigningKey, type VerifyingKey, verifySignature } from "./signing-keys.js";

// The test vector of docs/adr/0009: the master private key whose seed is the bytes 0, 1, ..., 31, public by
// construction, which protects nothing.
const VECTOR_MASTER_KEY = "AGE-SECRET-KEY-PQ-1QQQSYQCYQ5RQWZQFPG9SCRGWPUGPZYSNZS23V9CCRYDPK8QARC0S5DYVQQ"; // gitleaks:allow
const VECTOR_HKDF_HEX = "cb8d2ecca8897dedd67770808a8fcac124215884fe4bc440b8913db9d3bdc124"; // gitleaks:allow
const VECTOR_PUBLIC_HEX = "9f10ad68a7eec32562a7624d37daf4ced581ca853e1e940018b7e770dd7b8c6c";
const VECTOR_PUBLIC_KEY = "pitrus-sign-pub1nug26698ampj2c48vfxn0kh5em2crj598c0fgqqcklnhphtm33kqz0u54l";

// Ed25519 in Node.js, through OpenSSL: an implementation independent of @noble/curves.
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

function nodePublicKey(secret: Uint8Array): Buffer {
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, secret]), format: "der", type: "pkcs8" });
  const jwk = createPublicKey(key).export({ format: "jwk" });
  return Buffer.from(jwk.x ?? "", "base64url");
}

function bytesOfVerifyingKey(text: string): Uint8Array {
  return bech32.fromWords(bech32.decode(text as `${string}1${string}`, false).words);
}

function verifyingKeyOfBytes(bytes: Uint8Array): string {
  return bech32.encode("pitrus-sign-pub", bech32.toWords(bytes), false);
}

// The field and the group of Ed25519, to write encodings that strict verification refuses.
const FIELD = 2n ** 255n - 19n;
const ORDER = 2n ** 252n + 27742317777372353535851937790883648493n;

function littleEndian(value: bigint, negative = false): Uint8Array {
  const bytes = new Uint8Array(32);
  let rest = value;
  for (let i = 0; i < 32; i++) {
    bytes[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  if (negative) {
    bytes[31] = (bytes[31] ?? 0) | 0x80;
  }
  return bytes;
}

function fromLittleEndian(bytes: Uint8Array): bigint {
  return bytes.reduceRight((value, byte) => (value << 8n) | BigInt(byte), 0n);
}

describe("the certification key", () => {
  it("is derived from the master key as the test vector of the ADR says", () => {
    const seed = Uint8Array.from({ length: 32 }, (_, i) => i);
    expect(bech32.encode("age-secret-key-pq-", bech32.toWords(seed), false).toUpperCase()).toBe(VECTOR_MASTER_KEY);

    const key = deriveCertificationKey(PrivateKey.parse(VECTOR_MASTER_KEY));

    expect(key.verifyingKey).toBe(VECTOR_PUBLIC_KEY);
    expect(Buffer.from(bytesOfVerifyingKey(key.verifyingKey)).toString("hex")).toBe(VECTOR_PUBLIC_HEX);
  });

  it("matches an independent derivation by Node.js: HKDF-SHA-256 then Ed25519 by OpenSSL", () => {
    const seed = Uint8Array.from({ length: 32 }, (_, i) => i);
    const secret = new Uint8Array(
      hkdfSync("sha256", seed, new Uint8Array(), new TextEncoder().encode(CERTIFICATION_KEY_LABEL), 32),
    );

    expect(Buffer.from(secret).toString("hex")).toBe(VECTOR_HKDF_HEX);
    expect(nodePublicKey(secret).toString("hex")).toBe(VECTOR_PUBLIC_HEX);
  });

  it("is the same for the same master key, and differs for another", async () => {
    const master = await ageStreamEncryption.generateKeyPair();
    const other = await ageStreamEncryption.generateKeyPair();

    const first = deriveCertificationKey(master.privateKey).verifyingKey;
    const again = deriveCertificationKey(PrivateKey.parse(master.privateKey.reveal())).verifyingKey;

    expect(again).toBe(first);
    expect(deriveCertificationKey(other.privateKey).verifyingKey).not.toBe(first);
  });

  it("signs what Node.js verifies, and the strict verification refuses a signature of another message", () => {
    const key = deriveCertificationKey(PrivateKey.parse(VECTOR_MASTER_KEY));
    const message = new TextEncoder().encode("a message");
    const signature = key.sign(message);
    const nodeKey = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(bytesOfVerifyingKey(key.verifyingKey)).toString("base64url") },
      format: "jwk",
    });

    expect(verify(null, message, nodeKey, signature)).toBe(true);
    expect(verifySignature(key.verifyingKey, message, signature)).toBe(true);
    expect(verifySignature(key.verifyingKey, new TextEncoder().encode("another"), signature)).toBe(false);
    expect(verifySignature(key.verifyingKey, message, signature.subarray(1))).toBe(false);
  });
});

describe("a signing key", () => {
  it("never shows its secret, and comes back from its text", () => {
    const key = SigningKey.generate();
    const text = key.toText();

    expect(text).toBeInstanceOf(Secret);
    for (const shown of [String(key), JSON.stringify({ key }), inspect(key), String(text), inspect(text)]) {
      expect(shown).not.toContain(text.reveal());
      expect(shown).not.toContain(text.reveal().slice(20, 40));
    }
    expect(text.reveal()).toMatch(/^PITRUS-SIGN-SECRET-1[02-9AC-HJ-NP-Z]+$/u);
    expect(SigningKey.parse(text).verifyingKey).toBe(key.verifyingKey);
    expect(SigningKey.parse(text.reveal()).verifyingKey).toBe(key.verifyingKey);
  });

  it("refuses a damaged text without quoting it", () => {
    const text = SigningKey.generate().toText().reveal();
    const damaged = `${text.slice(0, 30)}${text[30] === "Q" ? "P" : "Q"}${text.slice(31)}`;
    for (const bad of [damaged, text.toLowerCase(), VECTOR_MASTER_KEY, ""]) {
      let caught: unknown;
      try {
        SigningKey.parse(bad);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      const shown = `${String(caught)} ${(caught as Error).stack ?? ""}`;
      // The prefix, which the message names, is no secret: what follows it is.
      for (let i = 20; i + 8 <= bad.length; i += 8) {
        expect(shown).not.toContain(bad.slice(i, i + 8));
      }
    }
  });

  it("has a verifying key that parses, and a damaged one that does not", () => {
    const key = SigningKey.generate().verifyingKey;

    expect(parseVerifyingKey(key)).toBe(key);
    expect(() => parseVerifyingKey(`${key.slice(0, -1)}${key.endsWith("q") ? "p" : "q"}`)).toThrow(/verifying key/u);
    expect(() => parseVerifyingKey(key.toUpperCase())).toThrow(/verifying key/u);
  });

  it("refuses a verifying key of small order, or in a non-canonical encoding, as strict verification does", () => {
    const refused = [
      // The neutral point, and points of order 2 and 4: a signature by them needs no private key.
      littleEndian(1n),
      littleEndian(FIELD - 1n),
      littleEndian(0n),
      littleEndian(0n, true),
      littleEndian(FIELD + 1n),
      // The point whose y is 3, of large order, written with y + p instead of y.
      littleEndian(FIELD + 3n),
    ];
    for (const bytes of refused) {
      expect(() => parseVerifyingKey(verifyingKeyOfBytes(bytes))).toThrow(/verifying key/u);
    }
    // The same point written canonically, which is a key.
    expect(parseVerifyingKey(verifyingKeyOfBytes(littleEndian(3n)))).toBe(verifyingKeyOfBytes(littleEndian(3n)));
  });

  it("refuses a signature in a non-canonical encoding, and the one a small-order key accepts for any message", () => {
    const key = SigningKey.generate();
    const message = new TextEncoder().encode("a message");
    const signature = key.sign(message);
    // The same signature with s + L in place of s: it would verify by the equation, and is refused.
    const shifted = signature.slice();
    shifted.set(littleEndian(fromLittleEndian(signature.subarray(32)) + ORDER), 32);
    expect(verifySignature(key.verifyingKey, message, signature)).toBe(true);
    expect(verifySignature(key.verifyingKey, message, shifted)).toBe(false);

    // Under ZIP-215, the neutral point as the key, R the neutral point written with y + p and s = 0 verify every
    // message. A key that parsing refuses never gets here, and verification refuses it anyway.
    const neutral = verifyingKeyOfBytes(littleEndian(1n)) as VerifyingKey;
    for (const r of [littleEndian(FIELD + 1n), littleEndian(1n)]) {
      const forged = new Uint8Array(64);
      forged.set(r);
      expect(verifySignature(neutral, message, forged)).toBe(false);
    }
  });

  it("refuses a signature whose R is written non-canonically, which ZIP-215 accepts", () => {
    const seed = new Uint8Array(32).fill(7);
    const key = SigningKey.fromSeed(seed);
    const { scalar, pointBytes } = ed25519.utils.getExtendedPublicKey(seed);
    const message = new TextEncoder().encode("a message");
    // The signer takes for R a point of order 4, whose y is 0, written with y = p, and s = k * a: the cofactored
    // equation holds, since 8R is the neutral point.
    const r = littleEndian(FIELD);
    const k = fromLittleEndian(sha512(new Uint8Array([...r, ...pointBytes, ...message]))) % ORDER;
    const signature = new Uint8Array([...r, ...littleEndian((k * scalar) % ORDER)]);

    expect(ed25519.verify(signature, message, pointBytes, { zip215: true })).toBe(true);
    expect(verifySignature(key.verifyingKey, message, signature)).toBe(false);
  });
});

describe("an agent certificate", () => {
  const agent = agentId("agent-1");

  it("binds the agent to its signing key, and reads back with the certification key", () => {
    const certification = SigningKey.generate();
    const signing = SigningKey.generate();
    const bytes = certifyAgent({ agent, signingKey: signing.verifyingKey, issued: at(0) }, certification);

    expect(readAgentCertificate(bytes, certification.verifyingKey, agent)).toEqual({
      agent,
      signingKey: signing.verifyingKey,
      issued: at(0),
    });
  });

  it("is refused when another key than the certification key signed it", () => {
    const certification = SigningKey.generate();
    const forger = SigningKey.generate();
    const bytes = certifyAgent({ agent, signingKey: forger.verifyingKey, issued: at(0) }, forger);

    expect(() => readAgentCertificate(bytes, certification.verifyingKey, agent)).toThrow(
      expect.objectContaining({ kind: "uncertified-agent", key: "agent-1/agent" }) as RepositoryError,
    );
  });

  it("is refused under the folder of another agent", () => {
    const certification = SigningKey.generate();
    const bytes = certifyAgent({ agent, signingKey: SigningKey.generate().verifyingKey, issued: at(0) }, certification);

    expect(() => readAgentCertificate(bytes, certification.verifyingKey, agentId("agent-2"))).toThrow(
      expect.objectContaining({ kind: "invalid-document" }) as RepositoryError,
    );
  });

  it("is refused once any of its bytes changed", () => {
    const certification = SigningKey.generate();
    const bytes = certifyAgent({ agent, signingKey: SigningKey.generate().verifyingKey, issued: at(0) }, certification);
    for (const position of [0, 20, bytes.length - 40, bytes.length - 2]) {
      const altered = Uint8Array.from(bytes);
      altered[position] = (altered[position] ?? 0) ^ 0x01;
      expect(() => readAgentCertificate(altered, certification.verifyingKey, agent)).toThrow(RepositoryError);
    }
  });
});

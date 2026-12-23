import { createHmac } from "node:crypto";

import { Secret } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { scramVerifier } from "./scram.js";

// The exchange of RFC 7677, section 3: the server's signature proves its server key.
const SALT = Buffer.from("W22ZaJ0SNY7soEsUEjb6gQ==", "base64");
const AUTH_MESSAGE = [
  "n=user,r=rOprNGfwEbeRWgbNEkqO",
  "r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096",
  "c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0",
].join(",");
const SERVER_SIGNATURE = "6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=";

describe("the SCRAM-SHA-256 verifier", () => {
  it("derives the keys of RFC 7677's exchange", () => {
    const verifier = scramVerifier(Secret.of("pencil"), SALT).reveal();
    const match = /^SCRAM-SHA-256\$4096:([^$]+)\$([^:]+):(.+)$/u.exec(verifier);
    expect(match?.[1]).toBe("W22ZaJ0SNY7soEsUEjb6gQ==");
    const serverKey = Buffer.from(match?.[3] ?? "", "base64");
    expect(createHmac("sha256", serverKey).update(AUTH_MESSAGE).digest("base64")).toBe(SERVER_SIGNATURE);
  });

  it("stays a secret, and refuses what SASLprep would change", () => {
    expect(String(scramVerifier(Secret.of("pencil")))).not.toContain("SCRAM");
    expect(() => scramVerifier(Secret.of("crème"))).toThrow();
    expect(() => scramVerifier(Secret.of(""))).toThrow();
  });
});

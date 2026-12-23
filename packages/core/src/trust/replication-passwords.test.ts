import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base64urlnopad } from "@scure/base";
import { describe, expect, it } from "vitest";

import { agentId, databaseId } from "../repository/layout.js";
import { replicationPassword } from "./replication-passwords.js";
import { SigningKey } from "./signing-keys.js";

const AGENT = agentId("agent-1");
const ORDERS = databaseId("orders");

describe("the password of a replication user", () => {
  it("is the same for the same key, agent, database and generation", () => {
    const key = SigningKey.generate();
    const again = SigningKey.parse(key.toText());
    expect(replicationPassword(again, AGENT, ORDERS, 1).reveal()).toBe(
      replicationPassword(key, AGENT, ORDERS, 1).reveal(),
    );
  });

  it("is another for another key, agent, database or generation", () => {
    const key = SigningKey.generate();
    const passwords = new Set(
      [
        replicationPassword(key, AGENT, ORDERS, 1),
        replicationPassword(key, AGENT, ORDERS, 2),
        replicationPassword(key, AGENT, databaseId("accounts"), 1),
        replicationPassword(key, agentId("agent-2"), ORDERS, 1),
        replicationPassword(SigningKey.generate(), AGENT, ORDERS, 1),
      ].map((password) => password.reveal()),
    );
    expect(passwords.size).toBe(5);
  });

  it("is 43 characters that need no quoting, and a known value for a known key", () => {
    const key = SigningKey.fromSeed(new Uint8Array(32).fill(7));
    const password = replicationPassword(key, AGENT, ORDERS, 1).reveal();
    expect(password).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    // The derivation of ADR 0027, computed apart: a change of it would change every password an agent connects with.
    const expected = hkdf(
      sha256,
      new Uint8Array(32).fill(7),
      undefined,
      new TextEncoder().encode("pitrus replication password v1\nagent-1\norders\n1"),
      32,
    );
    expect(password).toBe(base64urlnopad.encode(expected));
    expect(String(replicationPassword(key, AGENT, ORDERS, 1))).not.toContain(password);
  });

  it("refuses a generation that is not a whole number from 1", () => {
    const key = SigningKey.generate();
    for (const generation of [0, -1, 1.5, Number.NaN]) {
      expect(() => replicationPassword(key, AGENT, ORDERS, generation)).toThrow(/generation/u);
    }
  });
});

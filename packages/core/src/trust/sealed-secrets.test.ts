import { describe, expect, it } from "vitest";

import { ageStreamEncryption } from "../encryption/age-stream-encryption.js";
import { agentId } from "../repository/layout.js";
import { MislabeledSecretError, openSecret, sealSecret, type SecretLabel } from "./sealed-secrets.js";
import { SigningKey } from "./signing-keys.js";

const PLATFORM: SecretLabel = { installationId: "installation-one", usage: "platform-key" };

function agentLabel(agent: string): SecretLabel {
  return { installationId: "installation-one", usage: "agent-signing-key", agent: agentId(agent) };
}

async function refusalOf(opening: Promise<string>): Promise<unknown> {
  return opening.catch((error: unknown) => error);
}

describe("a secret sealed to an account key", () => {
  it("opens with that account's private key only", async () => {
    const ada = await ageStreamEncryption.generateKeyPair();
    const grace = await ageStreamEncryption.generateKeyPair();
    const sealed = await sealSecret("platform-api-key-0123", ada.publicKey, PLATFORM);
    expect(sealed).toMatch(/^[A-Za-z0-9_-]+$/u);
    expect(await openSecret(sealed, ada.privateKey, PLATFORM)).toBe("platform-api-key-0123");
    await expect(openSecret(sealed, grace.privateKey, PLATFORM)).rejects.toThrow();
  });

  it("is refused for another use or another installation than its own", async () => {
    const ada = await ageStreamEncryption.generateKeyPair();
    const master = await ageStreamEncryption.generateKeyPair();
    // A copy of the master key put in the place of the platform key, or brought from another installation.
    const sealed = await sealSecret(master.privateKey.reveal(), ada.publicKey, {
      installationId: "installation-one",
      usage: "master-key",
    });
    for (const label of [PLATFORM, { installationId: "installation-two", usage: "master-key" } as const]) {
      const refusal = await refusalOf(openSecret(sealed, ada.privateKey, label));
      expect(refusal).toBeInstanceOf(MislabeledSecretError);
      expect((refusal as Error).message).not.toContain("SECRET");
    }
  });

  it("holds an agent's signing key for that agent only", async () => {
    const ada = await ageStreamEncryption.generateKeyPair();
    const key = SigningKey.generate();
    const sealed = await sealSecret(key.toText().reveal(), ada.publicKey, agentLabel("agent-1"));
    const opened = SigningKey.parse(await openSecret(sealed, ada.privateKey, agentLabel("agent-1")));
    expect(opened.verifyingKey).toBe(key.verifyingKey);
    // Another agent's key, or the platform key's place, is refused: neither prefix starts the other.
    for (const label of [agentLabel("agent-10"), agentLabel("agent"), PLATFORM]) {
      expect(await refusalOf(openSecret(sealed, ada.privateKey, label))).toBeInstanceOf(MislabeledSecretError);
    }
    const platform = await sealSecret("agent-1\nplatform-api-key", ada.publicKey, PLATFORM);
    expect(await refusalOf(openSecret(platform, ada.privateKey, agentLabel("agent-1")))).toBeInstanceOf(
      MislabeledSecretError,
    );
  });

  it("refuses a sealed form that is not base64url", async () => {
    const ada = await ageStreamEncryption.generateKeyPair();
    await expect(openSecret("not base64url!", ada.privateKey, PLATFORM)).rejects.toThrow();
  });
});

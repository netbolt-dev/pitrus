import { ageStreamEncryption, deriveCertificationKey, verifySignature } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { fromBase64url } from "./encoding.js";
import { fingerprint, shortFingerprint } from "./fingerprint.js";
import {
  addressIn,
  MasterKeyRefused,
  readMasterKey,
  recoveryCodesIn,
  rescueFile,
  rescueFileName,
} from "./master-key-file.js";
import { type PossessionContext, possessionMessage, proveHolding } from "./possession.js";

const WORDS = { intro: "What it is.", codes: "The codes.", masterKey: "The key." };

describe("the fingerprint of a public key", () => {
  it("reads in five groups of four digits, and names the rescue file", async () => {
    const one = await ageStreamEncryption.generateKeyPair();
    const two = await ageStreamEncryption.generateKeyPair();
    expect(await fingerprint(one.publicKey)).toMatch(/^[0-9a-f]{4}( [0-9a-f]{4}){4}$/u);
    expect(await fingerprint(one.publicKey)).not.toBe(await fingerprint(two.publicKey));
    const short = await shortFingerprint(one.publicKey);
    expect((await fingerprint(one.publicKey)).replace(" ", "").startsWith(short)).toBe(true);
    expect(rescueFileName("pitrus.example.test", short)).toBe(`pitrus-rescue-pitrus.example.test-${short}.txt`);
  });
});

describe("the rescue file", () => {
  it("is an age identity file, its recovery codes in comments, which reads back as the installation's key", async () => {
    const master = await ageStreamEncryption.generateKeyPair();
    const text = rescueFile(master, ["aaaa-bbbb", "cccc-dddd"], new Date("2026-12-19T10:00:00.123Z"), WORDS);
    expect(text).toBe(
      [
        "# What it is.",
        "#",
        "# The codes.",
        "#   aaaa-bbbb",
        "#   cccc-dddd",
        "#",
        "# The key.",
        "# created: 2026-12-19T10:00:00Z",
        `# public key: ${master.publicKey}`,
        master.privateKey.reveal(),
        "",
      ].join("\n"),
    );
    expect((await readMasterKey(text, master.publicKey)).reveal()).toBe(master.privateKey.reveal());
    // Pasted alone, with spaces or Windows line ends.
    expect((await readMasterKey(`  ${master.privateKey.reveal()}\r\n`, master.publicKey)).reveal()).toBe(
      master.privateKey.reveal(),
    );
  });

  it("gives back its codes and its address, never its key", async () => {
    const master = await ageStreamEncryption.generateKeyPair();
    const codes = ["ABCD-EFGH-JKLM-NPQR", "2345-6789-ABCD-EFGH"];
    const intro = "Rescue file of Pitrus (https://pitrus.example.test:8443), kept off the server.";
    const text = rescueFile(master, codes, new Date(), { ...WORDS, intro });
    expect(recoveryCodesIn(text)).toEqual(codes);
    expect(recoveryCodesIn(text.replaceAll("\n", "\r\n"))).toEqual(codes);
    // A sentence that quotes a code is not one, and neither is any piece of the key.
    expect(recoveryCodesIn(`# such as ${codes[0] ?? ""}\n${master.privateKey.reveal()}`)).toEqual([]);
    expect(addressIn(text)).toBe("https://pitrus.example.test:8443");
    expect(addressIn(codes.join("\n"))).toBeUndefined();
  });

  it("keeps each sentence in a comment, whatever its line breaks", async () => {
    const master = await ageStreamEncryption.generateKeyPair();
    const text = rescueFile(master, [], new Date(), { ...WORDS, intro: "One line,\r\nAGE-SECRET-KEY-PQ-1FAKE" });
    const bare = text.split("\n").filter((line) => line !== "" && !line.startsWith("#"));
    expect(bare).toEqual([master.privateKey.reveal()]);
  });

  it("is refused when it holds no key, an older key that is not post-quantum, or another installation's key", async () => {
    const master = await ageStreamEncryption.generateKeyPair();
    const other = await ageStreamEncryption.generateKeyPair();
    const cases: [string, string][] = [
      ["# only a comment\nnothing else", "not_a_key"],
      ["AGE-SECRET-KEY-PQ-1NOTAVALIDKEY", "not_a_key"],
      ["AGE-SECRET-KEY-1NOTAREALKEY", "not_hybrid_key"],
      [rescueFile(other, [], new Date(), WORDS), "wrong_master_key"],
    ];
    for (const [text, reason] of cases) {
      const refusal = await readMasterKey(text, master.publicKey).catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(MasterKeyRefused);
      expect((refusal as MasterKeyRefused).reason).toBe(reason);
      expect((refusal as Error).message).not.toContain("SECRET");
    }
  });
});

describe("the proof of holding the master key", () => {
  it("is a signature of the certification key over the message the server rebuilds, for one action only", async () => {
    const master = await ageStreamEncryption.generateKeyPair();
    const context: PossessionContext = {
      action: "keep",
      accountId: "account-ada",
      masterPublicKey: master.publicKey,
      installationId: "installation-one",
      challenge: "a-challenge-of-the-server",
    };
    const proof = proveHolding(master.privateKey, context);
    expect(proof.challenge).toBe(context.challenge);
    const certification = deriveCertificationKey(master.privateKey).verifyingKey;
    const signature = fromBase64url(proof.signature);
    expect(verifySignature(certification, possessionMessage(context), signature)).toBe(true);
    for (const other of [
      { ...context, action: "stop_keeping" as const },
      { ...context, accountId: "account-grace" },
      { ...context, installationId: "installation-two" },
      { ...context, challenge: "another-challenge" },
    ]) {
      expect(verifySignature(certification, possessionMessage(other), signature)).toBe(false);
    }
  });
});

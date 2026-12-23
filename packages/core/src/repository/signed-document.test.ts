import { describe, expect, it } from "vitest";

import { SigningKey } from "../trust/signing-keys.js";
import { RepositoryError } from "./errors.js";
import { escapeKeyPart, agentId, databaseId, chainId, restoreInputsKey } from "./layout.js";
import { parseTime, writeTime } from "./schema.js";
import { MAX_SIGNED_DOCUMENT_BYTES, readSignedDocument, writeSignedDocument } from "./signed-document.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function refusal(read: () => unknown): RepositoryError {
  try {
    read();
  } catch (error) {
    if (error instanceof RepositoryError) {
      return error;
    }
    throw error;
  }
  throw new Error("The document was accepted.");
}

describe("a signed document", () => {
  const key = SigningKey.generate();

  it("is its JSON, then one line of signature, and reads back", () => {
    const bytes = writeSignedDocument("agent-state", { agent: "a" }, key);
    const lines = decoder.decode(bytes).split("\n");

    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0] ?? "")).toEqual({ format: 1, type: "agent-state", agent: "a" });
    expect(lines[1]).toMatch(/^pitrus-signature-v1 ed25519 [A-Za-z0-9_-]{86}$/u);
    expect(lines[2]).toBe("");

    const fields = readSignedDocument(bytes, "agent-state", key.verifyingKey, "a/state");
    expect(fields.string("agent")).toBe("a");
    fields.end();
  });

  it("is signed the same way each time: a failed upload is retried with the same bytes", () => {
    expect(writeSignedDocument("agent-state", { agent: "a" }, key)).toEqual(
      writeSignedDocument("agent-state", { agent: "a" }, key),
    );
  });

  it("is refused if signed by another key", () => {
    const bytes = writeSignedDocument("agent-state", { agent: "a" }, SigningKey.generate());

    expect(refusal(() => readSignedDocument(bytes, "agent-state", key.verifyingKey, "a/state")).kind).toBe(
      "invalid-signature",
    );
  });

  it("is refused as another type, even when its JSON claims that type: the signature binds the type", () => {
    const bytes = writeSignedDocument("index-part", { agent: "a" }, key);
    const text = decoder.decode(bytes).replace('"type":"index-part"', '"type":"agent-state"');
    const relabelled = encoder.encode(text);

    expect(refusal(() => readSignedDocument(bytes, "agent-state", key.verifyingKey, "a/state")).kind).toBe(
      "invalid-signature",
    );
    expect(refusal(() => readSignedDocument(relabelled, "agent-state", key.verifyingKey, "a/state")).kind).toBe(
      "invalid-signature",
    );
  });

  it("is refused when its JSON or its signature line changes, or bytes are added", () => {
    const bytes = writeSignedDocument("agent-state", { agent: "a", sequence: 1 }, key);
    const text = decoder.decode(bytes);
    const variants = [
      text.replace('"sequence":1', '"sequence":2'),
      text.replace('"sequence":1', '"sequence": 1'),
      `${text}\n`,
      ` ${text}`,
      text.replace("ed25519 ", "ed25519  ").slice(0, -2) + "\n",
      text.slice(0, -1),
    ];
    for (const variant of variants) {
      expect(
        refusal(() => readSignedDocument(encoder.encode(variant), "agent-state", key.verifyingKey, "x")),
      ).toBeInstanceOf(RepositoryError);
    }
  });

  it("is refused, once its signature verified, if it is of a newer format or holds a field the format lacks", () => {
    const newer = encoder.encode(
      decoder
        .decode(writeSignedDocument("agent-state", {}, key))
        .split("\n")[0]
        ?.replace('"format":1', '"format":2'),
    );
    // Signed again by the right key, to reach the check of the format.
    const resigned = (payload: Uint8Array): Uint8Array => {
      const message = encoder.encode("pitrus-signature-v1\nagent-state\n");
      const signed = new Uint8Array(message.length + payload.length);
      signed.set(message);
      signed.set(payload, message.length);
      const trailer = `\npitrus-signature-v1 ed25519 ${Buffer.from(key.sign(signed)).toString("base64url")}\n`;
      return encoder.encode(decoder.decode(payload) + trailer);
    };

    expect(refusal(() => readSignedDocument(resigned(newer), "agent-state", key.verifyingKey, "x")).kind).toBe(
      "unsupported-format",
    );

    const extra = readSignedDocument(
      writeSignedDocument("agent-state", { agent: "a", unknown: true }, key),
      "agent-state",
      key.verifyingKey,
      "x",
    );
    extra.string("agent");
    expect(
      refusal(() => {
        extra.end();
      }).kind,
    ).toBe("invalid-document");
  });

  it("is never written nor read beyond its size limit", () => {
    expect(() => writeSignedDocument("index-part", { entries: "x".repeat(MAX_SIGNED_DOCUMENT_BYTES) }, key)).toThrow(
      /at most/u,
    );
    expect(
      refusal(() =>
        readSignedDocument(new Uint8Array(MAX_SIGNED_DOCUMENT_BYTES + 1), "agent-state", key.verifyingKey, "x"),
      ).kind,
    ).toBe("invalid-document");
  });
});

describe("the layout of a repository", () => {
  it("escapes an engine's opaque text so that it stays one level of a key, and two texts never meet", () => {
    expect(escapeKeyPart("000000010000000000000003")).toBe("000000010000000000000003");
    expect(escapeKeyPart("0/16B3748")).toBe("0%2F16B3748");
    expect(escapeKeyPart("a.b")).toBe("a%2Eb");
    expect(escapeKeyPart("%2E")).toBe("%252E");
    expect(escapeKeyPart("é")).toBe("%C3%A9");
    expect(escapeKeyPart("..")).toBe("%2E%2E");
    expect(() => escapeKeyPart("")).toThrow();
  });

  it("refuses a text that is not well-formed Unicode, which would share its key with another", () => {
    // A lone surrogate would be encoded as U+FFFD, the key of the text that holds U+FFFD.
    expect(escapeKeyPart("a\uFFFDb")).toBe("a%EF%BF%BDb");
    expect(() => escapeKeyPart("a\uD800b")).toThrow(/well-formed/u);
    expect(() => escapeKeyPart("\uDC00")).toThrow(/well-formed/u);
    expect(escapeKeyPart("\uD83D\uDE00")).toBe("%F0%9F%98%80");
  });

  it("takes Pitrus's identifiers only, and keeps the names the repository uses", () => {
    expect(agentId("agent-1")).toBe("agent-1");
    expect(() => agentId("Agent")).toThrow();
    expect(() => agentId("a/b")).toThrow();
    expect(() => agentId("interface")).toThrow(/cannot be interface or restores/u);
    expect(() => agentId("restores")).toThrow(/cannot be interface or restores/u);
    expect(restoreInputsKey("p1")).toBe("restores/p1/inputs");
    expect(() => restoreInputsKey("../p1")).toThrow();
    expect(() => databaseId("agent")).toThrow();
    expect(() => databaseId("state")).toThrow();
    expect(chainId("agent")).toBe("agent");
    expect(() => chainId("x".repeat(64))).toThrow();
  });

  it("writes instants in UTC to the millisecond, and reads nothing else", () => {
    const time = new Date(Date.UTC(2026, 11, 19, 10, 0, 0, 5));

    expect(writeTime(time)).toBe("2026-12-19T10:00:00.005Z");
    expect(parseTime("2026-12-19T10:00:00.005Z")).toEqual(time);
    for (const bad of ["2026-12-19T10:00:00Z", "2026-12-19T11:00:00.005+01:00", "2026-02-30T10:00:00.000Z"]) {
      expect(() => parseTime(bad)).toThrow();
    }
  });
});

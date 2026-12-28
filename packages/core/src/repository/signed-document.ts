// The signed documents of the repository: an agent certificate, an index part, an agent state
// (docs/adr/0009-certify-agents-with-a-key-derived-from-the-master-key.md), and under `interface/` an interface
// certificate and the manifest of a tool backup (docs/adr/0032-back-up-the-tool-data-signed-by-a-certified-interface-key.md). The signature covers the exact bytes of
// the document as stored, so that no canonical form of JSON is needed: the reader checks the signature over the
// bytes it downloaded, then parses them, never the reverse.
//
// A file is the payload, a line feed, then one line of signature:
//
//   <payload: UTF-8 JSON>\n
//   pitrus-signature-v1 ed25519 <signature: 86 characters of base64url without padding>\n
//
// The signed message is "pitrus-signature-v1\n" + the document type + "\n" + the payload, so that a signature made
// for one type of document never verifies as another.

import { base64urlnopad } from "@scure/base";

import { type SigningKey, type VerifyingKey, verifySignature } from "../trust/signing-keys.js";
import { RepositoryError } from "./errors.js";
import { type ObjectStorage, readObjectBytes } from "./object-storage.js";
import { Fields, FORMAT_VERSION } from "./schema.js";

/**
 * The types of signed documents, each signed by its own key: the certification key (the certificates), an agent's
 * (its index parts and its state), or the interface's (the manifest of a tool backup).
 */
export type SignedDocumentType =
  "agent-certificate" | "index-part" | "agent-state" | "interface-certificate" | "interface-retirement" | "tool-backup";

const SIGNATURE_VERSION = "pitrus-signature-v1";
const TRAILER_START = `\n${SIGNATURE_VERSION} ed25519 `;
const SIGNATURE_CHARACTERS = 86;
const TRAILER_LENGTH = TRAILER_START.length + SIGNATURE_CHARACTERS + 1;

/** The largest signed document read or written: an index part, the largest, holds a few thousand entries. */
export const MAX_SIGNED_DOCUMENT_BYTES = 4 * 1024 * 1024;

const encoder = new TextEncoder();

function signedMessage(type: SignedDocumentType, payload: Uint8Array): Uint8Array {
  const prefix = encoder.encode(`${SIGNATURE_VERSION}\n${type}\n`);
  const message = new Uint8Array(prefix.length + payload.length);
  message.set(prefix);
  message.set(payload, prefix.length);
  return message;
}

/**
 * Writes a signed document: its fields as JSON, with `format` and `type` first, then its signature.
 *
 * @throws If the document would be larger than {@link MAX_SIGNED_DOCUMENT_BYTES}.
 */
export function writeSignedDocument(
  type: SignedDocumentType,
  fields: Readonly<Record<string, unknown>>,
  key: SigningKey,
): Uint8Array {
  const payload = encoder.encode(JSON.stringify({ format: FORMAT_VERSION, type, ...fields }));
  const signature = base64urlnopad.encode(key.sign(signedMessage(type, payload)));
  const trailer = encoder.encode(`${TRAILER_START}${signature}\n`);
  if (payload.length + trailer.length > MAX_SIGNED_DOCUMENT_BYTES) {
    throw new Error(`A signed document holds at most ${String(MAX_SIGNED_DOCUMENT_BYTES)} bytes.`);
  }
  const bytes = new Uint8Array(payload.length + trailer.length);
  bytes.set(payload);
  bytes.set(trailer, payload.length);
  return bytes;
}

/**
 * Checks the signature of a document over its exact bytes, then parses it, then checks its format version and type.
 *
 * @param objectKey Where the document was read, for the messages.
 * @returns The document's fields, `format` and `type` already read.
 * @throws {RepositoryError} `invalid-signature` if the signature does not verify with the key, `unsupported-format`
 *   if the document is of another format version, `invalid-document` if it is malformed or of another type.
 */
export function readSignedDocument(
  bytes: Uint8Array,
  type: SignedDocumentType,
  key: VerifyingKey,
  objectKey: string,
): Fields {
  if (bytes.length > MAX_SIGNED_DOCUMENT_BYTES || bytes.length <= TRAILER_LENGTH) {
    throw new RepositoryError("invalid-document", objectKey, "Not a signed document of the repository.");
  }
  const payload = bytes.subarray(0, bytes.length - TRAILER_LENGTH);
  let trailer: string;
  try {
    trailer = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(bytes.length - TRAILER_LENGTH));
  } catch {
    throw new RepositoryError("invalid-document", objectKey, "Not a signed document of the repository.");
  }
  if (!trailer.startsWith(TRAILER_START) || !trailer.endsWith("\n")) {
    throw new RepositoryError("invalid-document", objectKey, "Not a signed document of the repository.");
  }
  let signature: Uint8Array;
  try {
    signature = base64urlnopad.decode(trailer.slice(TRAILER_START.length, -1));
  } catch {
    throw new RepositoryError("invalid-document", objectKey, "The signature line of the document is malformed.");
  }
  if (!verifySignature(key, signedMessage(type, payload), signature)) {
    throw new RepositoryError(
      "invalid-signature",
      objectKey,
      `The signature of the ${type} does not verify with the key it must be signed by.`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload));
  } catch {
    throw new RepositoryError("invalid-document", objectKey, "The signed document is not UTF-8 JSON.");
  }
  const fields = Fields.of(parsed, objectKey);
  if (fields.count("format") !== FORMAT_VERSION) {
    throw new RepositoryError(
      "unsupported-format",
      objectKey,
      `The document is of a format version this version of Pitrus does not read (it reads ${String(FORMAT_VERSION)}).`,
    );
  }
  if (fields.string("type") !== type) {
    fields.fail("type", `is not ${type}`);
  }
  return fields;
}

/**
 * Reads the bytes of a signed document from the storage, without checking them yet; undefined if the object is absent.
 *
 * @throws {RepositoryError} `invalid-document` if the object is larger than a signed document can be. The errors of the
 *   storage itself pass through.
 */
export async function readDocumentBytes(storage: ObjectStorage, key: string): Promise<Uint8Array | undefined> {
  try {
    return await readObjectBytes(storage, key, MAX_SIGNED_DOCUMENT_BYTES);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("The object is larger")) {
      throw new RepositoryError("invalid-document", key, "The document is larger than a signed document can be.");
    }
    throw error;
  }
}

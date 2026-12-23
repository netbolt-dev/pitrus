// The signed documents of the tool backups (docs/adr/0032-back-up-the-tool-data-signed-by-a-certified-interface-key.md):
// the certificate of an interface signing key, signed by the certification key, and the manifest of each backup, signed
// by the interface's key. Both have the form of the repository's documents (docs/adr/0009): the exact bytes, then one
// line of signature, checked before anything is parsed.

import { type Digest, parseDigest } from "../repository/digest.js";
import { writeTime } from "../repository/schema.js";
import { readSignedDocument, writeSignedDocument } from "../repository/signed-document.js";
import { parseVerifyingKey, type SigningKey, type VerifyingKey } from "../trust/signing-keys.js";
import {
  type InterfaceId,
  interfaceCertificateKey,
  interfaceId,
  interfaceRetirementKey,
  type ToolBackupId,
  toolBackupId,
  toolBackupKeys,
} from "./layout.js";

/** What an interface certificate states: this interface signs its tool backups with this key. */
export interface InterfaceCertificate {
  readonly interface: InterfaceId;
  readonly signingKey: VerifyingKey;
  /** When a holder of the master key certified the key. */
  readonly issued: Date;
}

/** Writes an interface certificate, signed by the certification key, as stored under `interface/<interface>/certificate`. */
export function certifyInterface(certificate: InterfaceCertificate, certificationKey: SigningKey): Uint8Array {
  return writeSignedDocument(
    "interface-certificate",
    {
      interface: interfaceId(certificate.interface),
      signingKey: parseVerifyingKey(certificate.signingKey),
      issued: writeTime(certificate.issued),
    },
    certificationKey,
  );
}

/**
 * Reads an interface certificate, and checks that the certification key signed it for that interface.
 *
 * @throws {RepositoryError} `invalid-signature` if the certification key did not sign it; `invalid-document` or
 *   `unsupported-format` as any signed document, and if it names another interface.
 */
export function readInterfaceCertificate(
  bytes: Uint8Array,
  certificationKey: VerifyingKey,
  id: InterfaceId,
): InterfaceCertificate {
  const fields = readSignedDocument(bytes, "interface-certificate", certificationKey, interfaceCertificateKey(id));
  if (fields.parsed("interface", interfaceId) !== id) {
    fields.fail("interface", "names another interface than the one whose folder holds the certificate");
  }
  const certificate: InterfaceCertificate = {
    interface: id,
    signingKey: fields.parsed("signingKey", parseVerifyingKey),
    issued: fields.time("issued"),
  };
  fields.end();
  return certificate;
}

/**
 * What an interface retirement states: the key of this interface may be in other hands since this time, so none of its
 * backups made after it is trusted. A holder of the master key signs it when they restore a backup of that interface:
 * the key of a server that was lost may have leaked with it.
 */
export interface InterfaceRetirement {
  readonly interface: InterfaceId;
  /** The time of the last backup of the interface still trusted: the one restored. */
  readonly retired: Date;
  /** When a holder of the master key signed the retirement. */
  readonly issued: Date;
}

/** Writes an interface retirement, signed by the certification key, as stored under `interface/<interface>/retired`. */
export function retireInterface(retirement: InterfaceRetirement, certificationKey: SigningKey): Uint8Array {
  return writeSignedDocument(
    "interface-retirement",
    {
      interface: interfaceId(retirement.interface),
      retired: writeTime(retirement.retired),
      issued: writeTime(retirement.issued),
    },
    certificationKey,
  );
}

/**
 * Reads an interface retirement, and checks that the certification key signed it for that interface.
 *
 * @throws {RepositoryError} `invalid-signature` if the certification key did not sign it; `invalid-document` or
 *   `unsupported-format` as any signed document, and if it names another interface.
 */
export function readInterfaceRetirement(
  bytes: Uint8Array,
  certificationKey: VerifyingKey,
  id: InterfaceId,
): InterfaceRetirement {
  const fields = readSignedDocument(bytes, "interface-retirement", certificationKey, interfaceRetirementKey(id));
  if (fields.parsed("interface", interfaceId) !== id) {
    fields.fail("interface", "names another interface than the one whose folder holds the retirement");
  }
  const retirement: InterfaceRetirement = {
    interface: id,
    retired: fields.time("retired"),
    issued: fields.time("issued"),
  };
  fields.end();
  return retirement;
}

/** An object of a backup as its manifest records it: its size and the digest of its bytes as stored. */
export interface ToolBackupObjectRecord {
  readonly size: number;
  readonly digest: Digest;
}

/** The manifest of a tool backup. */
export interface ToolBackupManifest {
  readonly interface: InterfaceId;
  readonly backup: ToolBackupId;
  /** When the copy of the tool data was taken. */
  readonly created: Date;
  /** The version of the layout of the tool data the backup holds: an opaque text, the name of its latest migration. */
  readonly schema: string;
  /** The backup's private key, sealed to the master public key. */
  readonly key: ToolBackupObjectRecord;
  /** The tool data, encrypted to the backup's public key. */
  readonly data: ToolBackupObjectRecord;
}

const MAX_SCHEMA_LENGTH = 200;

function record(value: ToolBackupObjectRecord): { size: number; digest: string } {
  if (!Number.isSafeInteger(value.size) || value.size < 0) {
    throw new Error("The size of an object is a non-negative integer.");
  }
  return { size: value.size, digest: parseDigest(value.digest) };
}

/** Writes the manifest of a backup, signed by the interface's key. */
export function writeToolBackupManifest(manifest: ToolBackupManifest, signingKey: SigningKey): Uint8Array {
  if (manifest.schema.length === 0 || manifest.schema.length > MAX_SCHEMA_LENGTH) {
    throw new Error(`The schema of a tool backup is a text of 1 to ${String(MAX_SCHEMA_LENGTH)} characters.`);
  }
  return writeSignedDocument(
    "tool-backup",
    {
      interface: interfaceId(manifest.interface),
      backup: toolBackupId(manifest.backup),
      created: writeTime(manifest.created),
      schema: manifest.schema,
      key: record(manifest.key),
      data: record(manifest.data),
    },
    signingKey,
  );
}

/**
 * Reads the manifest of a backup, and checks that the interface's key signed it for that backup.
 *
 * @throws {RepositoryError} `invalid-signature` if the interface's key did not sign it; `invalid-document` or
 *   `unsupported-format` as any signed document, and if it names another interface or backup.
 */
export function readToolBackupManifest(
  bytes: Uint8Array,
  signingKey: VerifyingKey,
  id: InterfaceId,
  backup: ToolBackupId,
): ToolBackupManifest {
  const fields = readSignedDocument(bytes, "tool-backup", signingKey, toolBackupKeys(id, backup).manifest);
  if (fields.parsed("interface", interfaceId) !== id) {
    fields.fail("interface", "names another interface than the one whose folder holds the manifest");
  }
  if (fields.parsed("backup", toolBackupId) !== backup) {
    fields.fail("backup", "names another backup than the one whose folder holds the manifest");
  }
  const created = fields.time("created");
  const schema = fields.string("schema");
  if (schema.length > MAX_SCHEMA_LENGTH) fields.fail("schema", "is too long");
  const object = (name: string): ToolBackupObjectRecord => {
    const values = fields.object(name);
    const read = { size: values.count("size"), digest: values.parsed("digest", parseDigest) };
    values.end();
    return read;
  };
  const manifest: ToolBackupManifest = {
    interface: id,
    backup,
    created,
    schema,
    key: object("key"),
    data: object("data"),
  };
  fields.end();
  return manifest;
}

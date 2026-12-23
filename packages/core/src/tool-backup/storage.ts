// Writing, finding and reading the tool backups in a repository
// (docs/adr/0032-back-up-the-tool-data-signed-by-a-certified-interface-key.md). A backup has its own key pair, as a
// chain does: its data is encrypted to its public key, its private key is sealed to the master public key. Its
// manifest, signed by the interface's key, is written last and records the size and digest of the two other objects:
// a backup cut short has no manifest, and a reader opens nothing that a verified manifest does not record.

import type { PrivateKey, PublicKey } from "../encryption/keys.js";
import type { StreamEncryption } from "../encryption/stream-encryption.js";
import { digestOf, measuredStream, nobleSha256, type Sha256Factory } from "../repository/digest.js";
import { RepositoryError, type RepositoryIssueKind } from "../repository/errors.js";
import { type ObjectStorage, readObjectBytes } from "../repository/object-storage.js";
import { decryptVerifiedObject, readVerifiedObject, sealChainKey, unsealChainKey } from "../repository/objects.js";
import { MAX_SIGNED_DOCUMENT_BYTES } from "../repository/signed-document.js";
import type { SigningKey, VerifyingKey } from "../trust/signing-keys.js";
import {
  type InterfaceCertificate,
  type InterfaceRetirement,
  readInterfaceCertificate,
  readInterfaceRetirement,
  readToolBackupManifest,
  type ToolBackupManifest,
  writeToolBackupManifest,
} from "./documents.js";
import {
  type InterfaceId,
  interfaceCertificateKey,
  interfaceRetirementKey,
  parseToolBackupKey,
  TOOL_BACKUPS_PREFIX,
  type ToolBackupId,
  toolBackupIdAt,
  toolBackupKeys,
} from "./layout.js";

/** What a tool backup is made of. */
export interface ToolBackupInput {
  readonly storage: ObjectStorage;
  readonly encryption: StreamEncryption;
  readonly interface: InterfaceId;
  /** The interface's signing key, which signs the manifest. */
  readonly signingKey: SigningKey;
  /** Its certificate, as the certification key signed it, stored once in the interface's folder. */
  readonly certificate: Uint8Array;
  /** The certification public key of the installation, which the certificate must verify with. */
  readonly certificationKey: VerifyingKey;
  /** The master public key, which the backup's private key is sealed to. */
  readonly masterKey: PublicKey;
  /** When the copy of the tool data was taken: the backup's identifier. */
  readonly created: Date;
  /** The name of the latest migration of the tool data copied. */
  readonly schema: string;
  /** The tool data, in clear: it is encrypted as it streams, never stored as it is. */
  readonly content: ReadableStream<Uint8Array>;
  /** The SHA-256 implementation; @noble/hashes by default. */
  readonly sha256?: Sha256Factory;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/**
 * Stores a tool backup: the interface's certificate where the folder lacks it or holds other bytes, the backup's
 * sealed private key, its data encrypted as it streams, then its signed manifest; then reads the backup back as a
 * restore would find it. Nothing is written if the certificate is not the interface's.
 *
 * @returns The manifest stored.
 * @throws If the certificate does not certify the signing key for that interface; the errors of the storage and of the
 *   content's stream, after which the backup has no manifest and does not exist; a {@link RepositoryError} if the
 *   backup stored would not be found, its certificate or its manifest changed, or its interface retired before it.
 */
export async function writeToolBackup(input: ToolBackupInput): Promise<ToolBackupManifest> {
  const certificate = readInterfaceCertificate(input.certificate, input.certificationKey, input.interface);
  if (certificate.signingKey !== input.signingKey.verifyingKey) {
    await input.content.cancel().catch(() => undefined);
    throw new Error("The interface certificate certifies another key than the one that signs.");
  }
  const sha256 = input.sha256 ?? nobleSha256;
  const backup = toolBackupIdAt(input.created);
  const keys = toolBackupKeys(input.interface, backup);
  try {
    // Written again when the stored one differs: a certificate damaged in the bucket would hide every backup.
    const certificateKey = interfaceCertificateKey(input.interface);
    const stored = await readObjectBytes(input.storage, certificateKey, MAX_SIGNED_DOCUMENT_BYTES).catch(
      () => undefined,
    );
    if (stored === undefined || !sameBytes(stored, input.certificate)) {
      await input.storage.put(certificateKey, input.certificate);
    }
    const pair = await input.encryption.generateKeyPair();
    const sealed = await sealChainKey(input.encryption, pair.privateKey, input.masterKey);
    await input.storage.put(keys.key, sealed);
    const encrypted = measuredStream(await input.encryption.encrypt(input.content, [pair.publicKey]), sha256);
    await input.storage.put(keys.data, encrypted.stream);
    const manifest: ToolBackupManifest = {
      interface: input.interface,
      backup,
      created: input.created,
      schema: input.schema,
      key: { size: sealed.length, digest: digestOf(sealed, sha256) },
      data: await encrypted.measure,
    };
    const signed = writeToolBackupManifest(manifest, input.signingKey);
    await input.storage.put(keys.manifest, signed);
    await checkStoredToolBackup(input.storage, input.certificationKey, manifest, signed);
    return manifest;
  } catch (error) {
    await input.content.cancel().catch(() => undefined);
    throw error;
  }
}

/** The certificate of an interface, if any, as stored and verified with the certification key. */
async function certificateOf(
  storage: ObjectStorage,
  certificationKey: VerifyingKey,
  id: InterfaceId,
): Promise<InterfaceCertificate | undefined> {
  const bytes = await readObjectBytes(storage, interfaceCertificateKey(id), MAX_SIGNED_DOCUMENT_BYTES);
  return bytes === undefined ? undefined : readInterfaceCertificate(bytes, certificationKey, id);
}

/**
 * The retirement of an interface, if any, as stored and verified with the certification key: a server reads its own
 * to learn that a restore elsewhere retired it.
 *
 * @throws {RepositoryError} If the retirement stored does not verify for that interface; the errors of the storage.
 */
export async function storedInterfaceRetirement(
  storage: ObjectStorage,
  certificationKey: VerifyingKey,
  id: InterfaceId,
): Promise<InterfaceRetirement | undefined> {
  const bytes = await readObjectBytes(storage, interfaceRetirementKey(id), MAX_SIGNED_DOCUMENT_BYTES);
  return bytes === undefined ? undefined : readInterfaceRetirement(bytes, certificationKey, id);
}

/** Whether a backup was made after its interface was retired: by a key that may be in other hands. */
function retiredBefore(manifest: ToolBackupManifest, retirement: InterfaceRetirement | undefined): boolean {
  return retirement !== undefined && manifest.created.getTime() > retirement.retired.getTime();
}

/**
 * Reads a backup just stored as a restore would find it: its interface's certificate, for the key that signed it, not
 * retired before it; the manifest as written; its key and data of the sizes recorded.
 */
async function checkStoredToolBackup(
  storage: ObjectStorage,
  certificationKey: VerifyingKey,
  manifest: ToolBackupManifest,
  signed: Uint8Array,
): Promise<void> {
  const keys = toolBackupKeys(manifest.interface, manifest.backup);
  const certificate = await certificateOf(storage, certificationKey, manifest.interface);
  if (certificate === undefined) {
    throw new RepositoryError("missing-object", interfaceCertificateKey(manifest.interface), "The certificate is gone");
  }
  const stored = await readObjectBytes(storage, keys.manifest, MAX_SIGNED_DOCUMENT_BYTES);
  if (stored === undefined) throw new RepositoryError("missing-object", keys.manifest, "The manifest is gone");
  readToolBackupManifest(stored, certificate.signingKey, manifest.interface, manifest.backup);
  if (!sameBytes(stored, signed)) {
    throw new RepositoryError("invalid-document", keys.manifest, "The manifest stored differs from the one written");
  }
  if (retiredBefore(manifest, await storedInterfaceRetirement(storage, certificationKey, manifest.interface))) {
    throw new RepositoryError("invalid-signature", keys.manifest, "The interface was retired before this backup");
  }
  for (const kind of ["key", "data"] as const) {
    const size = (await storage.stat(keys[kind]))?.size;
    if (size === undefined) throw new RepositoryError("missing-object", keys[kind], "The object is gone");
    if (size !== manifest[kind].size) {
      throw new RepositoryError("size-mismatch", keys[kind], "The object differs from its manifest");
    }
  }
}

/**
 * Stores the retirement of an interface that a holder of the master key signed, once it verifies; an earlier
 * retirement already stored stays, since it trusts fewer backups.
 *
 * @returns The retirement that holds.
 * @throws {RepositoryError} If the document does not verify for that interface; the errors of the storage.
 */
export async function storeInterfaceRetirement(
  storage: ObjectStorage,
  document: Uint8Array,
  certificationKey: VerifyingKey,
  id: InterfaceId,
): Promise<InterfaceRetirement> {
  const retirement = readInterfaceRetirement(document, certificationKey, id);
  try {
    const stored = await storedInterfaceRetirement(storage, certificationKey, id);
    if (stored !== undefined && stored.retired.getTime() <= retirement.retired.getTime()) return stored;
  } catch (error) {
    // A retirement that does not verify is replaced.
    if (!(error instanceof RepositoryError)) throw error;
  }
  await storage.put(interfaceRetirementKey(id), document);
  return retirement;
}

/** A tool backup found and verified: its manifest, and the certificate of the key that signed it. */
export interface FoundToolBackup {
  readonly manifest: ToolBackupManifest;
  readonly certificate: InterfaceCertificate;
}

/** Something under `interface/` that a reader does not trust, and why. */
export interface ToolBackupIssue {
  readonly key: string;
  readonly kind: RepositoryIssueKind;
}

/** What the folder of the tool backups holds. */
export interface ToolBackupListing {
  /** The backups whose certificate and manifest verify, and whose objects are all there: newest first. */
  readonly backups: readonly FoundToolBackup[];
  /** The backups of a certified interface that have no manifest: cut short, or being written. */
  readonly incomplete: readonly { readonly interface: InterfaceId; readonly backup: ToolBackupId }[];
  /** What does not verify, or is not where a backup's objects go: never used. */
  readonly issues: readonly ToolBackupIssue[];
}

function issueOf(error: unknown, key: string): ToolBackupIssue {
  if (error instanceof RepositoryError) return { key: error.key, kind: error.kind };
  return { key, kind: "invalid-document" };
}

/**
 * Finds the tool backups of a repository and verifies each from the certification key: the certificate of its
 * interface, then its manifest with the key the certificate names. The objects of a backup are only listed here, and
 * checked against the manifest when they are read.
 *
 * @throws The errors of the storage.
 */
export async function listToolBackups(
  storage: ObjectStorage,
  certificationKey: VerifyingKey,
): Promise<ToolBackupListing> {
  const certificates = new Set<InterfaceId>();
  const retirements = new Set<InterfaceId>();
  const folders = new Map<string, { interface: InterfaceId; backup: ToolBackupId; objects: Set<string> }>();
  const issues: ToolBackupIssue[] = [];
  for await (const key of storage.list(TOOL_BACKUPS_PREFIX)) {
    const object = parseToolBackupKey(key);
    if (object === undefined) {
      issues.push({ key, kind: "unlisted-object" });
    } else if (object.kind === "certificate") {
      certificates.add(object.interface);
    } else if (object.kind === "retirement") {
      retirements.add(object.interface);
    } else {
      const folder = `${object.interface}/${object.backup}`;
      const entry = folders.get(folder) ?? { interface: object.interface, backup: object.backup, objects: new Set() };
      entry.objects.add(object.kind);
      folders.set(folder, entry);
    }
  }

  const certified = new Map<InterfaceId, InterfaceCertificate>();
  for (const id of certificates) {
    const key = interfaceCertificateKey(id);
    try {
      const bytes = await readObjectBytes(storage, key, MAX_SIGNED_DOCUMENT_BYTES);
      if (bytes === undefined) continue;
      certified.set(id, readInterfaceCertificate(bytes, certificationKey, id));
    } catch (error) {
      if (!(error instanceof RepositoryError)) throw error;
      issues.push(issueOf(error, key));
    }
  }

  const retired = new Map<InterfaceId, InterfaceRetirement>();
  for (const id of retirements) {
    try {
      const retirement = await storedInterfaceRetirement(storage, certificationKey, id);
      if (retirement !== undefined) retired.set(id, retirement);
    } catch (error) {
      if (!(error instanceof RepositoryError)) throw error;
      issues.push(issueOf(error, interfaceRetirementKey(id)));
    }
  }

  const backups: FoundToolBackup[] = [];
  const incomplete: { interface: InterfaceId; backup: ToolBackupId }[] = [];
  for (const folder of folders.values()) {
    const keys = toolBackupKeys(folder.interface, folder.backup);
    const certificate = certified.get(folder.interface);
    if (certificate === undefined) {
      for (const kind of folder.objects) {
        issues.push({ key: keys[kind as keyof typeof keys], kind: "invalid-signature" });
      }
      continue;
    }
    if (!folder.objects.has("manifest")) {
      incomplete.push({ interface: folder.interface, backup: folder.backup });
      continue;
    }
    try {
      const bytes = await readObjectBytes(storage, keys.manifest, MAX_SIGNED_DOCUMENT_BYTES);
      if (bytes === undefined) continue;
      const manifest = readToolBackupManifest(bytes, certificate.signingKey, folder.interface, folder.backup);
      if (retiredBefore(manifest, retired.get(folder.interface))) {
        issues.push({ key: keys.manifest, kind: "invalid-signature" });
        continue;
      }
      const missing = (["key", "data"] as const).find((kind) => !folder.objects.has(kind));
      if (missing !== undefined) {
        issues.push({ key: keys[missing], kind: "missing-object" });
        continue;
      }
      backups.push({ manifest, certificate });
    } catch (error) {
      if (!(error instanceof RepositoryError)) throw error;
      issues.push(issueOf(error, keys.manifest));
    }
  }
  backups.sort(
    (a, b) =>
      b.manifest.created.getTime() - a.manifest.created.getTime() ||
      (a.manifest.interface < b.manifest.interface ? -1 : 1),
  );
  return { backups, incomplete, issues };
}

/**
 * Reads the sealed private key of a verified backup, checked against its manifest: the browser opens it with the master
 * key.
 *
 * @throws {RepositoryError} `missing-object`, `size-mismatch` or `digest-mismatch`.
 */
export function readToolBackupKey(
  storage: ObjectStorage,
  manifest: ToolBackupManifest,
  sha256?: Sha256Factory,
): Promise<Uint8Array> {
  const key = toolBackupKeys(manifest.interface, manifest.backup).key;
  return readVerifiedObject(storage, { key, ...manifest.key }, sha256 === undefined ? {} : { sha256 });
}

/**
 * Opens the sealed private key of a backup with the master private key.
 *
 * @throws If the master key does not open it, or it holds no hybrid private key. No message quotes a key.
 */
export function unsealToolBackupKey(
  encryption: StreamEncryption,
  sealed: Uint8Array,
  masterKey: PrivateKey,
): Promise<PrivateKey> {
  return unsealChainKey(encryption, sealed, masterKey);
}

/**
 * Opens the data of a verified backup with its private key: its size is checked before any byte is read, its digest
 * as it streams, and the decrypted stream ends without an error only once both matched. Until then, its bytes are
 * untrusted: write them aside, and use them only after the end.
 *
 * @throws {RepositoryError} `missing-object` or `size-mismatch`; the errors of the decryption.
 */
export function openToolBackup(
  storage: ObjectStorage,
  encryption: StreamEncryption,
  manifest: ToolBackupManifest,
  backupKey: PrivateKey,
  sha256?: Sha256Factory,
): Promise<ReadableStream<Uint8Array>> {
  const key = toolBackupKeys(manifest.interface, manifest.backup).data;
  return decryptVerifiedObject(
    storage,
    encryption,
    { key, ...manifest.data },
    [backupKey],
    sha256 === undefined ? {} : { sha256 },
  );
}

/**
 * Deletes a backup: its manifest first, so that a deletion cut short leaves a backup without a manifest, which no
 * reader takes, then its key and its data.
 */
export async function deleteToolBackup(
  storage: ObjectStorage,
  backup: { readonly interface: InterfaceId; readonly backup: ToolBackupId },
): Promise<void> {
  const keys = toolBackupKeys(backup.interface, backup.backup);
  await storage.delete(keys.manifest);
  await storage.delete(keys.key);
  await storage.delete(keys.data);
}

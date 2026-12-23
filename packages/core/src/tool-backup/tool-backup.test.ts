import { describe, expect, it } from "vitest";

import { ageStreamEncryption } from "../encryption/age-stream-encryption.js";
import type { KeyPair } from "../encryption/keys.js";
import { bytesOf, patternedBytes, streamOf } from "../encryption/streams.test-support.js";
import { RepositoryError } from "../repository/errors.js";
import type { ObjectStorage } from "../repository/object-storage.js";
import { verifyRepository } from "../repository/verification.js";
import { MemoryObjectStorage } from "../testing/memory-object-storage.js";
import { deriveCertificationKey } from "../trust/certification.js";
import { SigningKey } from "../trust/signing-keys.js";
import {
  certifyInterface,
  readInterfaceCertificate,
  readInterfaceRetirement,
  readToolBackupManifest,
  retireInterface,
} from "./documents.js";
import {
  interfaceCertificateKey,
  interfaceId,
  interfaceRetirementKey,
  newInterfaceId,
  parseToolBackupKey,
  toolBackupId,
  toolBackupIdAt,
  toolBackupKeys,
  toolBackupTime,
} from "./layout.js";
import {
  deleteToolBackup,
  listToolBackups,
  openToolBackup,
  readToolBackupKey,
  storeInterfaceRetirement,
  unsealToolBackupKey,
  writeToolBackup,
} from "./storage.js";

const encryption = ageStreamEncryption;
const at = (minutes: number): Date => new Date(Date.UTC(2026, 11, 20, 10, minutes, 0, 250));

/** An installation: its master key, and an interface whose key the certification key certified. */
async function installation(id = "interface-a") {
  const master: KeyPair = await encryption.generateKeyPair();
  const certification = deriveCertificationKey(master.privateKey);
  const signingKey = SigningKey.generate();
  const name = interfaceId(id);
  const certificate = certifyInterface(
    { interface: name, signingKey: signingKey.verifyingKey, issued: at(0) },
    certification,
  );
  return { master, certification, signingKey, interface: name, certificate, storage: new MemoryObjectStorage() };
}

type Installation = Awaited<ReturnType<typeof installation>>;

function backUp(
  installed: Omit<Installation, "storage"> & { storage: ObjectStorage },
  content: Uint8Array,
  created: Date,
  schema = "0003_settings",
) {
  return writeToolBackup({
    storage: installed.storage,
    encryption,
    interface: installed.interface,
    signingKey: installed.signingKey,
    certificate: installed.certificate,
    certificationKey: installed.certification.verifyingKey,
    masterKey: installed.master.publicKey,
    created,
    schema,
    content: streamOf(content, 4096),
  });
}

async function corrupt(storage: MemoryObjectStorage, key: string, change: (bytes: Uint8Array) => Uint8Array) {
  const object = await storage.get(key);
  if (object === undefined) throw new Error(`No object ${key}.`);
  await storage.put(key, change(await bytesOf(object.content)));
}

describe("the layout of the tool backups", () => {
  it("names a backup by the time it started, in UTC, and reads it back", () => {
    const id = toolBackupIdAt(new Date("2026-12-20T09:05:07.042Z"));
    expect(id).toBe("20261220-090507-042");
    expect(toolBackupId(id)).toBe(id);
    expect(toolBackupTime(id).toISOString()).toBe("2026-12-20T09:05:07.042Z");
    expect(() => toolBackupId("20261320-090507-042")).toThrow(/time it started/u);
    expect(() => toolBackupId("20261220-090507")).toThrow(/time it started/u);
  });

  it("keeps each interface in its own folder under interface/", () => {
    const id = interfaceId("abc");
    const backup = toolBackupId("20261220-090507-042");
    expect(interfaceCertificateKey(id)).toBe("interface/abc/certificate");
    expect(toolBackupKeys(id, backup)).toEqual({
      manifest: "interface/abc/20261220-090507-042/manifest",
      key: "interface/abc/20261220-090507-042/key",
      data: "interface/abc/20261220-090507-042/data",
    });
    expect(parseToolBackupKey("interface/abc/certificate")).toEqual({ kind: "certificate", interface: "abc" });
    expect(parseToolBackupKey("interface/abc/20261220-090507-042/data")).toEqual({
      kind: "data",
      interface: "abc",
      backup: "20261220-090507-042",
    });
    for (const key of [
      "agent-1/agent",
      "interface/abc",
      "interface/ABC/certificate",
      "interface/abc/20261220-090507-042/other",
      "interface/abc/yesterday/data",
      "interface/abc/20261220-090507-042/data/more",
    ]) {
      expect(parseToolBackupKey(key), key).toBeUndefined();
    }
  });

  it("makes interface identifiers at random", () => {
    const first = newInterfaceId();
    expect(first).toMatch(/^[a-z2-7]{20}$/u);
    expect(newInterfaceId()).not.toBe(first);
    expect(() => interfaceId("Not-An-Id")).toThrow(/lower-case/u);
  });
});

describe("a tool backup", () => {
  it("stores the tool data encrypted, and gives it back whole with the master key alone", async () => {
    const installed = await installation();
    const content = patternedBytes(300_000);
    const manifest = await backUp(installed, content, at(1));

    expect(manifest.backup).toBe("20261220-100100-250");
    expect(manifest.data.size).toBeGreaterThan(content.length);
    const keys = toolBackupKeys(installed.interface, manifest.backup);
    expect(installed.storage.keys()).toEqual([
      "interface/interface-a/20261220-100100-250/data",
      "interface/interface-a/20261220-100100-250/key",
      "interface/interface-a/20261220-100100-250/manifest",
      "interface/interface-a/certificate",
    ]);
    // Nothing of the tool data is stored in clear.
    const stored = await bytesOf((await installed.storage.get(keys.data))?.content ?? streamOf(new Uint8Array()));
    expect(Buffer.from(stored).includes(Buffer.from(content.subarray(0, 64)))).toBe(false);

    // A new installation: the certification key, derived from the master key, verifies everything.
    const certification = deriveCertificationKey(installed.master.privateKey).verifyingKey;
    const listing = await listToolBackups(installed.storage, certification);
    expect(listing.issues).toEqual([]);
    expect(listing.backups.map((found) => found.manifest)).toEqual([manifest]);
    const sealed = await readToolBackupKey(installed.storage, manifest);
    const key = await unsealToolBackupKey(encryption, sealed, installed.master.privateKey);
    const restored = await bytesOf(await openToolBackup(installed.storage, encryption, manifest, key));
    expect(Buffer.compare(restored, content)).toBe(0);
  });

  it("writes the certificate once, and lists the newest backups first", async () => {
    const installed = await installation();
    const older = await backUp(installed, patternedBytes(10), at(1));
    const newer = await backUp(installed, patternedBytes(20), at(2), "0004_monitoring");
    const listing = await listToolBackups(installed.storage, installed.certification.verifyingKey);
    expect(listing.backups.map((found) => found.manifest.backup)).toEqual([newer.backup, older.backup]);
    expect(listing.backups[0]?.manifest.schema).toBe("0004_monitoring");
    expect(installed.storage.keys().filter((key) => key.endsWith("certificate"))).toHaveLength(1);
  });

  it("refuses to sign with a key its certificate does not certify", async () => {
    const installed = await installation();
    await expect(
      writeToolBackup({
        storage: installed.storage,
        encryption,
        interface: installed.interface,
        signingKey: SigningKey.generate(),
        certificate: installed.certificate,
        certificationKey: installed.certification.verifyingKey,
        masterKey: installed.master.publicKey,
        created: at(1),
        schema: "0001",
        content: streamOf(patternedBytes(10)),
      }),
    ).rejects.toThrow(/another key/u);
    expect(installed.storage.keys()).toEqual([]);
  });

  it("leaves no manifest when the tool data cannot be read to its end: the backup does not exist", async () => {
    const installed = await installation();
    const failing = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("disk failure"));
      },
    });
    await expect(
      writeToolBackup({
        storage: installed.storage,
        encryption,
        interface: installed.interface,
        signingKey: installed.signingKey,
        certificate: installed.certificate,
        certificationKey: installed.certification.verifyingKey,
        masterKey: installed.master.publicKey,
        created: at(1),
        schema: "0001",
        content: failing,
      }),
    ).rejects.toThrow(/disk failure/u);
    expect(installed.storage.keys().some((key) => key.endsWith("manifest"))).toBe(false);
    const listing = await listToolBackups(installed.storage, installed.certification.verifyingKey);
    expect(listing.backups).toEqual([]);
    expect(listing.incomplete).toEqual([{ interface: "interface-a", backup: "20261220-100100-250" }]);
  });
});

describe("a forged or damaged tool backup", () => {
  it("is refused when its interface was certified by another master key", async () => {
    const installed = await installation();
    await backUp(installed, patternedBytes(100), at(1));
    // Someone who can write in the bucket brings an interface of their own, certified by their own master key.
    const forger = await installation("forged");
    await forger.storage.put(interfaceCertificateKey(forger.interface), forger.certificate);
    await backUp({ ...forger, storage: installed.storage }, patternedBytes(100), at(5));

    const listing = await listToolBackups(installed.storage, installed.certification.verifyingKey);
    expect(listing.backups.map((found) => found.manifest.interface)).toEqual(["interface-a"]);
    expect(listing.issues).toEqual(
      expect.arrayContaining([
        { key: "interface/forged/certificate", kind: "invalid-signature" },
        { key: "interface/forged/20261220-100500-250/manifest", kind: "invalid-signature" },
        { key: "interface/forged/20261220-100500-250/data", kind: "invalid-signature" },
      ]),
    );
  });

  it("is refused when its manifest was changed after it was signed", async () => {
    const installed = await installation();
    const kept = await backUp(installed, patternedBytes(100), at(1));
    const changed = await backUp(installed, patternedBytes(100), at(3));
    const key = toolBackupKeys(installed.interface, changed.backup).manifest;
    await corrupt(installed.storage, key, (bytes) => {
      const copy = Uint8Array.from(bytes);
      copy[20] = (copy[20] ?? 0) ^ 1;
      return copy;
    });
    const listing = await listToolBackups(installed.storage, installed.certification.verifyingKey);
    expect(listing.backups.map((found) => found.manifest.backup)).toEqual([kept.backup]);
    expect(listing.issues).toEqual([{ key, kind: "invalid-signature" }]);
  });

  it("is refused when its interface certificate was signed by another key than the certification key", async () => {
    const installed = await installation();
    const other = SigningKey.generate();
    const forged = certifyInterface(
      { interface: installed.interface, signingKey: other.verifyingKey, issued: at(0) },
      other,
    );
    expect(() => readInterfaceCertificate(forged, installed.certification.verifyingKey, installed.interface)).toThrow(
      /does not verify/u,
    );
  });

  it("is refused when a manifest is moved to another backup's folder", async () => {
    const installed = await installation();
    const manifest = await backUp(installed, patternedBytes(100), at(1));
    const bytes = await bytesOf(
      (await installed.storage.get(toolBackupKeys(installed.interface, manifest.backup).manifest))?.content ??
        streamOf(new Uint8Array()),
    );
    const elsewhere = toolBackupId("20261220-110000-000");
    expect(() =>
      readToolBackupManifest(bytes, installed.signingKey.verifyingKey, installed.interface, elsewhere),
    ).toThrow(/another backup/u);
  });

  it("is refused when its data or its key was replaced, before it is opened or as it streams", async () => {
    const installed = await installation();
    const content = patternedBytes(200_000);
    const manifest = await backUp(installed, content, at(1));
    const keys = toolBackupKeys(installed.interface, manifest.backup);
    const key = await unsealToolBackupKey(
      encryption,
      await readToolBackupKey(installed.storage, manifest),
      installed.master.privateKey,
    );

    // A byte changed near the end: the digest, checked as the data streams, fails the stream instead of ending it.
    await corrupt(installed.storage, keys.data, (bytes) => {
      const copy = Uint8Array.from(bytes);
      copy[copy.length - 10] = (copy[copy.length - 10] ?? 0) ^ 1;
      return copy;
    });
    await expect(bytesOf(await openToolBackup(installed.storage, encryption, manifest, key))).rejects.toThrow();

    await corrupt(installed.storage, keys.data, (bytes) => bytes.subarray(0, bytes.length - 1));
    await expect(openToolBackup(installed.storage, encryption, manifest, key)).rejects.toThrow(/size/u);

    await corrupt(installed.storage, keys.key, (bytes) => {
      const copy = Uint8Array.from(bytes);
      copy[copy.length - 1] = (copy[copy.length - 1] ?? 0) ^ 1;
      return copy;
    });
    await expect(readToolBackupKey(installed.storage, manifest)).rejects.toThrow(/digest/u);
  });

  it("is reported missing when one of its objects is gone", async () => {
    const installed = await installation();
    const manifest = await backUp(installed, patternedBytes(100), at(1));
    await installed.storage.delete(toolBackupKeys(installed.interface, manifest.backup).key);
    const listing = await listToolBackups(installed.storage, installed.certification.verifyingKey);
    expect(listing.backups).toEqual([]);
    expect(listing.issues).toEqual([
      { key: toolBackupKeys(installed.interface, manifest.backup).key, kind: "missing-object" },
    ]);
  });

  it("does not open with another master key", async () => {
    const installed = await installation();
    const manifest = await backUp(installed, patternedBytes(100), at(1));
    const other = await encryption.generateKeyPair();
    await expect(
      unsealToolBackupKey(encryption, await readToolBackupKey(installed.storage, manifest), other.privateKey),
    ).rejects.toThrow();
  });
});

describe("a backup moved between interfaces", () => {
  it("is refused when a certificate is moved to another interface's folder", async () => {
    const installed = await installation();
    const elsewhere = interfaceId("interface-b");
    expect(() =>
      readInterfaceCertificate(installed.certificate, installed.certification.verifyingKey, elsewhere),
    ).toThrow(/another interface/u);
    // In the bucket: the backups of the folder it was moved to are not trusted.
    await installed.storage.put(interfaceCertificateKey(elsewhere), installed.certificate);
    const listing = await listToolBackups(installed.storage, installed.certification.verifyingKey);
    expect(listing.issues).toEqual([{ key: interfaceCertificateKey(elsewhere), kind: "invalid-document" }]);
  });

  it("is refused when a manifest is moved to the folder of another interface that certifies the same key", async () => {
    const installed = await installation();
    const manifest = await backUp(installed, patternedBytes(100), at(1));
    const elsewhere = interfaceId("interface-b");
    // The certification key certified the same signing key for another interface: the manifest still names its own.
    await installed.storage.put(
      interfaceCertificateKey(elsewhere),
      certifyInterface(
        { interface: elsewhere, signingKey: installed.signingKey.verifyingKey, issued: at(0) },
        installed.certification,
      ),
    );
    const from = toolBackupKeys(installed.interface, manifest.backup);
    const to = toolBackupKeys(elsewhere, manifest.backup);
    for (const kind of ["manifest", "key", "data"] as const) {
      await installed.storage.put(to[kind], installed.storage.bytes(from[kind]) ?? new Uint8Array());
    }
    const listing = await listToolBackups(installed.storage, installed.certification.verifyingKey);
    expect(listing.backups.map((found) => found.manifest.interface)).toEqual(["interface-a"]);
    expect(listing.issues).toEqual([{ key: to.manifest, kind: "invalid-document" }]);
  });
});

describe("the certificate in the bucket", () => {
  it("is written again by the next backup when it was damaged", async () => {
    const installed = await installation();
    await backUp(installed, patternedBytes(10), at(1));
    await installed.storage.put(interfaceCertificateKey(installed.interface), new TextEncoder().encode("damaged"));
    expect((await listToolBackups(installed.storage, installed.certification.verifyingKey)).backups).toEqual([]);
    await backUp(installed, patternedBytes(10), at(2));
    expect(installed.storage.bytes(interfaceCertificateKey(installed.interface))).toEqual(installed.certificate);
    expect((await listToolBackups(installed.storage, installed.certification.verifyingKey)).backups).toHaveLength(2);
  });

  it("makes the backup fail when it does not stay as written: a restore would not find the backup", async () => {
    const installed = await installation();
    const certificateKey = interfaceCertificateKey(installed.interface);
    // A storage where someone replaces the certificate as soon as it is written.
    const storage = {
      put: async (key: string, content: Uint8Array | ReadableStream<Uint8Array>) => {
        await installed.storage.put(key, key === certificateKey ? new TextEncoder().encode("damaged") : content);
      },
      get: (key: string) => installed.storage.get(key),
      stat: (key: string) => installed.storage.stat(key),
      list: (prefix: string) => installed.storage.list(prefix),
      delete: (key: string) => installed.storage.delete(key),
    };
    await expect(backUp({ ...installed, storage }, patternedBytes(10), at(1))).rejects.toBeInstanceOf(RepositoryError);
  });
});

describe("the retirement of an interface", () => {
  it("leaves trusted only the backups made up to its time, and is signed by the certification key only", async () => {
    const installed = await installation();
    const kept = await backUp(installed, patternedBytes(10), at(1));
    const restored = await backUp(installed, patternedBytes(10), at(2));
    const later = await backUp(installed, patternedBytes(10), at(3));
    const retirement = retireInterface(
      { interface: installed.interface, retired: restored.created, issued: at(10) },
      installed.certification,
    );
    await storeInterfaceRetirement(
      installed.storage,
      retirement,
      installed.certification.verifyingKey,
      installed.interface,
    );
    const listing = await listToolBackups(installed.storage, installed.certification.verifyingKey);
    expect(listing.backups.map((found) => found.manifest.backup)).toEqual([restored.backup, kept.backup]);
    expect(listing.issues).toEqual([
      { key: toolBackupKeys(installed.interface, later.backup).manifest, kind: "invalid-signature" },
    ]);

    // Whoever holds the interface key cannot sign a backup after it, nor lift it without the certification key.
    await expect(backUp(installed, patternedBytes(10), at(20))).rejects.toBeInstanceOf(RepositoryError);
    const forged = retireInterface(
      { interface: installed.interface, retired: at(59), issued: at(59) },
      installed.signingKey,
    );
    await expect(
      storeInterfaceRetirement(installed.storage, forged, installed.certification.verifyingKey, installed.interface),
    ).rejects.toBeInstanceOf(RepositoryError);
    await installed.storage.put(interfaceRetirementKey(installed.interface), forged);
    const replaced = await listToolBackups(installed.storage, installed.certification.verifyingKey);
    expect(replaced.issues).toEqual(
      expect.arrayContaining([{ key: interfaceRetirementKey(installed.interface), kind: "invalid-signature" }]),
    );
  });

  it("keeps the earliest time when an interface is retired twice", async () => {
    const installed = await installation();
    const retire = (minutes: number) =>
      storeInterfaceRetirement(
        installed.storage,
        retireInterface(
          { interface: installed.interface, retired: at(minutes), issued: at(30) },
          installed.certification,
        ),
        installed.certification.verifyingKey,
        installed.interface,
      );
    expect((await retire(5)).retired).toEqual(at(5));
    expect((await retire(8)).retired).toEqual(at(5));
    expect((await retire(2)).retired).toEqual(at(2));
    const stored = installed.storage.bytes(interfaceRetirementKey(installed.interface)) ?? new Uint8Array();
    expect(readInterfaceRetirement(stored, installed.certification.verifyingKey, installed.interface).retired).toEqual(
      at(2),
    );
    expect(() =>
      readInterfaceRetirement(stored, installed.certification.verifyingKey, interfaceId("interface-b")),
    ).toThrow();
  });
});

describe("the deletion of a tool backup", () => {
  it("removes its manifest first, then its key and its data", async () => {
    const installed = await installation();
    const kept = await backUp(installed, patternedBytes(100), at(1));
    const deleted = await backUp(installed, patternedBytes(100), at(2));
    const order: string[] = [];
    const storage = installed.storage;
    await deleteToolBackup(
      {
        put: (key, content) => storage.put(key, content),
        get: (key) => storage.get(key),
        stat: (key) => storage.stat(key),
        list: (prefix) => storage.list(prefix),
        delete: async (key) => {
          order.push(key);
          await storage.delete(key);
        },
      },
      deleted,
    );
    const keys = toolBackupKeys(installed.interface, deleted.backup);
    expect(order).toEqual([keys.manifest, keys.key, keys.data]);
    const listing = await listToolBackups(installed.storage, installed.certification.verifyingKey);
    expect(listing.backups.map((found) => found.manifest.backup)).toEqual([kept.backup]);
  });
});

describe("the verification of the repository", () => {
  it("leaves the tool backups to their own reading: none is reported as unlisted", async () => {
    const installed = await installation();
    await backUp(installed, patternedBytes(100), at(1));
    const report = await verifyRepository(installed.storage, {
      certificationKey: installed.certification.verifyingKey,
    });
    expect(report.issues).toEqual([]);
    expect(report.unlisted).toEqual([]);
  });
});

import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { PrivateKey } from "../encryption/keys.js";
import type { StreamEncryption } from "../encryption/stream-encryption.js";
import { bytesOf, streamOf } from "../encryption/streams.test-support.js";
import { publicKeyOf } from "../encryption/age-stream-encryption.js";
import { digestOf, measuredStream, type Sha256Factory } from "./digest.js";
import { RepositoryError } from "./errors.js";
import type { ObjectStorage } from "./object-storage.js";
import {
  decryptVerifiedObject,
  openListedObject,
  openVerifiedObject,
  sealChainKey,
  unsealChainKey,
} from "./objects.js";
import { contentOf, encryption, settle, type TestChain, TestInstallation, defined } from "./repository.test-support.js";

/** A chain with a full backup and a segment, its index stored. */
async function chainWithObjects(): Promise<{ installation: TestInstallation; chain: TestChain }> {
  const installation = await TestInstallation.create();
  const agent = await installation.installAgent("agent-1");
  const chain = await agent.startChain("orders", "c1");
  await chain.uploadBackup(0, contentOf(200_000, 1), 0);
  await chain.uploadSegment("s1", contentOf(70_000, 2), 1);
  await chain.commit(2);
  return { installation, chain };
}

/** An encryption that records whether it was asked to decrypt. */
function watched(): { encryption: StreamEncryption; decrypted: () => number } {
  let decrypted = 0;
  return {
    encryption: {
      ...encryption,
      decrypt(ciphertext: ReadableStream<Uint8Array>, keys: readonly PrivateKey[]) {
        decrypted += 1;
        return encryption.decrypt(ciphertext, keys);
      },
    },
    decrypted: () => decrypted,
  };
}

describe("reading an object of the repository", () => {
  it("gives back what the agent uploaded, decrypted, once it matched its index", async () => {
    const { installation, chain } = await chainWithObjects();
    const index = defined(chain.index);

    for (const object of [defined(index.backups[0]).object, defined(index.segments[0]).object]) {
      const plaintext = await decryptVerifiedObject(installation.storage, encryption, object, [chain.keys.privateKey]);
      expect(await bytesOf(plaintext)).toEqual(chain.plaintexts.get(object.key));
    }
  });

  it("refuses an object that the index does not list, even one encrypted with the chain's key", async () => {
    const { installation, chain } = await chainWithObjects();
    const planted = "agent-1/orders/log/1/s2.c1";
    await installation.storage.put(
      planted,
      await encryption.encrypt(streamOf(contentOf(1000, 3)), [chain.keys.publicKey]),
    );

    await expect(openListedObject(installation.storage, defined(chain.index), planted)).rejects.toMatchObject({
      kind: "unlisted-object",
      key: planted,
    });
    expect(installation.storage.reads.get(planted)).toBeUndefined();
  });

  it("refuses an object of another size before decrypting any of it", async () => {
    const { installation, chain } = await chainWithObjects();
    const object = defined(defined(chain.index).segments[0]).object;
    installation.storage.alter(object.key, (bytes) => bytes.subarray(0, bytes.length - 1));
    const { encryption: spy, decrypted } = watched();

    await expect(
      decryptVerifiedObject(installation.storage, spy, object, [chain.keys.privateKey]),
    ).rejects.toMatchObject({ kind: "size-mismatch", key: object.key });
    expect(decrypted()).toBe(0);
  });

  it("refuses an object replaced by another one encrypted with the chain's public key, of the same size", async () => {
    const { installation, chain } = await chainWithObjects();
    const object = defined(defined(chain.index).segments[0]).object;
    // Anyone can encrypt for a public key: age does not tell who wrote a file. Same length, same recipient: same size.
    const forged = await bytesOf(await encryption.encrypt(streamOf(contentOf(70_000, 99)), [chain.keys.publicKey]));
    expect(forged.length).toBe(object.size);
    await installation.storage.put(object.key, forged);

    const plaintext = await decryptVerifiedObject(installation.storage, encryption, object, [chain.keys.privateKey]);
    const outcome = await settle(plaintext);

    // The decryption itself succeeded: only the digest tells, and the stream fails instead of ending.
    expect(outcome).toBeInstanceOf(RepositoryError);
    expect(outcome).toMatchObject({ kind: "digest-mismatch", key: object.key });
  });

  it("fails the decrypted stream instead of ending it when the digest does not match", async () => {
    const { installation, chain } = await chainWithObjects();
    const object = defined(defined(chain.index).segments[0]).object;
    // A forgery age decrypts without complaint: only the digest can tell.
    const forged = await bytesOf(await encryption.encrypt(streamOf(contentOf(70_000, 99)), [chain.keys.publicKey]));
    expect(forged.length).toBe(object.size);
    await installation.storage.put(object.key, forged);

    const plaintext = await decryptVerifiedObject(installation.storage, encryption, object, [chain.keys.privateKey]);
    const reader = plaintext.getReader();
    let ended = false;
    let failure: unknown;
    try {
      for (;;) {
        const { done } = await reader.read();
        if (done) {
          ended = true;
          break;
        }
      }
    } catch (error) {
      failure = error;
    }

    // Whoever reads the plaintext never sees it end: it fails, and keeps nothing.
    expect(ended).toBe(false);
    expect(failure).toMatchObject({ kind: "digest-mismatch", key: object.key });
  });

  it("refuses a missing object, and one longer than recorded as soon as it runs past its size", async () => {
    const { installation, chain } = await chainWithObjects();
    const [backup, segment] = [
      defined(defined(chain.index).backups[0]).object,
      defined(defined(chain.index).segments[0]).object,
    ];
    await installation.storage.delete(backup.key);
    await expect(openVerifiedObject(installation.storage, backup)).rejects.toMatchObject({ kind: "missing-object" });

    // A storage that reports the recorded size but streams more.
    const lying: ObjectStorage = {
      put: (key, content) => installation.storage.put(key, content),
      get: (key) =>
        Promise.resolve(
          key === segment.key
            ? { size: segment.size, content: streamOf(new Uint8Array(segment.size + 10)) }
            : undefined,
        ),
      stat: (key) => installation.storage.stat(key),
      list: (prefix) => installation.storage.list(prefix),
      delete: (key) => installation.storage.delete(key),
    };
    const opened = await openVerifiedObject(lying, segment);
    expect(await settle(opened.content)).toMatchObject({ kind: "size-mismatch" });
  });

  it("measures what it uploads as the readers do, with any SHA-256 that gives the same bytes", async () => {
    const bytes = contentOf(150_000, 4);
    const nodeSha256: Sha256Factory = () => {
      const hash = createHash("sha256");
      return { update: (chunk) => hash.update(chunk), digest: () => new Uint8Array(hash.digest()) };
    };
    const { stream, measure } = measuredStream(streamOf(bytes, 4096), nodeSha256);

    expect(await bytesOf(stream)).toEqual(bytes);
    expect(await measure).toEqual({ size: bytes.length, digest: digestOf(bytes) });
    expect(digestOf(bytes)).toBe(`sha256:${createHash("sha256").update(bytes).digest("hex")}`);
  });

  it("seals a chain key to the master key, which alone opens it", async () => {
    const master = await encryption.generateKeyPair();
    const other = await encryption.generateKeyPair();
    const chainKey = await encryption.generateKeyPair();
    const sealed = await sealChainKey(encryption, chainKey.privateKey, master.publicKey);

    expect(new TextDecoder().decode(sealed)).not.toContain(chainKey.privateKey.reveal());
    const opened = await unsealChainKey(encryption, sealed, master.privateKey);
    expect(opened.reveal()).toBe(chainKey.privateKey.reveal());
    expect(await publicKeyOf(opened)).toBe(chainKey.publicKey);
    await expect(unsealChainKey(encryption, sealed, other.privateKey)).rejects.toThrow(/none of the private keys/u);
  });
});

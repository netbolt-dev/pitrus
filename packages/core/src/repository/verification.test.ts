import { describe, expect, it, vi } from "vitest";

import { bytesOf, streamOf } from "../encryption/streams.test-support.js";
import { PrivateKey } from "../encryption/keys.js";
import { certifyAgent, deriveCertificationKey } from "../trust/certification.js";
import { SigningKey } from "../trust/signing-keys.js";
import { writeAgentState } from "./agent-state.js";
import { ChainIndexWriter, listedObjects } from "./chain-index.js";
import { agentId, agentKey, firstLayoutStateKey, stateKey, STORAGE_TRIAL_KEY } from "./layout.js";
import type { ObjectStorage } from "./object-storage.js";
import { decryptVerifiedObject, readVerifiedObject, unsealChainKey } from "./objects.js";
import { at, contentOf, encryption, type TestAgent, TestInstallation, defined } from "./repository.test-support.js";
import { type RepositoryReport, verifyRepository } from "./verification.js";

// Whole repositories, truly encrypted and signed: well under a second at rest, over five on a loaded machine of the CI.
vi.setConfig({ testTimeout: 30_000 });

/**
 * A repository as agents leave it after a few hours: two agents, three databases, a change of chain on one of them
 * with the current segment uploaded under the keys of both chains, and a tool backup.
 */
async function repository(): Promise<{ installation: TestInstallation; first: TestAgent; second: TestAgent }> {
  const installation = await TestInstallation.create();
  const first = await installation.installAgent("agent-1");
  const second = await installation.installAgent("agent-2");

  const c1 = await first.startChain("orders", "c1");
  await c1.uploadBackup(0, contentOf(90_000, 1), 0);
  await c1.uploadSegment("s1", contentOf(5000, 2), 1);
  await c1.uploadSegment("s2", contentOf(1000, 3), 2, { upload: 0 });
  await c1.commit(3);
  await c1.uploadBackup(1, contentOf(20_000, 4), 4);
  await c1.commit(5);

  // A new chain starts: from now on, the log is encrypted with its key, including the rest of the current segment.
  const c2 = await first.startChain("orders", "c2", { previousChain: c1.id });
  await c1.uploadSegment("s2", contentOf(3000, 5), 6, { upload: 1, encryptedWith: c2 });
  await c1.commit(6);
  await c2.uploadBackup(0, contentOf(90_000, 6), 7);
  await c2.commit(8);
  const s2 = await c1.uploadSegment("s2", contentOf(5000, 7), 9, { encryptedWith: c2 });
  await c1.commit(9, true);
  // The segment that holds the start of c2's backup extends both chains: one object, in both indexes.
  c2.list(s2, c1.plaintexts);
  await c2.uploadSegment("s3", contentOf(5000, 8), 10);
  await c2.commit(10);

  const billing = await first.startChain("billing", "b1");
  await billing.uploadBackup(0, contentOf(30_000, 9), 0);
  await billing.uploadSegment("s1", contentOf(5000, 10), 1);
  await billing.commit(2);

  const users = await second.startChain("users", "u1", { databaseName: "users", platform: { name: "p", id: "x" } });
  await users.uploadBackup(0, contentOf(30_000, 11), 0);
  await users.commit(1);

  await first.writeState(at(11));
  await second.writeState(at(11));
  await installation.storage.put("interface/tool-backup-1", contentOf(100, 12));
  await installation.storage.put("restores/p1/inputs", contentOf(100, 13));
  await installation.storage.put(STORAGE_TRIAL_KEY, contentOf(10, 14));
  return { installation, first, second };
}

function kinds(report: RepositoryReport): string[] {
  return report.issues.map((issue) => `${issue.kind} ${issue.key}`);
}

describe("a repository takeover", () => {
  it("verifies a whole repository from the master key alone, and restores every object with it", async () => {
    const { installation, first, second } = await repository();
    // All the new installation has: the text of the master private key, and the storage.
    const storage: ObjectStorage = installation.storage;
    const masterKey = PrivateKey.parse(installation.master.privateKey.reveal());

    const report = await verifyRepository(storage, {
      certificationKey: deriveCertificationKey(masterKey).verifyingKey,
      master: { key: masterKey, encryption },
    });

    expect(report.issues).toEqual([]);
    expect(report.agents.map((agent) => agent.agent)).toEqual(["agent-1", "agent-2"]);
    expect(report.agents.map((agent) => agent.chains.map((chain) => `${chain.database}/${chain.chain}`))).toEqual([
      ["billing/b1", "orders/c1", "orders/c2"],
      ["users/u1"],
    ]);
    // The first uploads of the current segment, replaced by later ones, are listed by no index: never used.
    expect(report.unlisted).toEqual(["agent-1/orders/log/1/s2.c1.current-0", "agent-1/orders/log/1/s2.c2.current-1"]);
    expect(report.progress.indexes).toEqual({
      "agent-1/billing/b1": 1,
      "agent-1/orders/c1": 4,
      "agent-1/orders/c2": 2,
      "agent-2/users/u1": 1,
    });

    // With the chain keys it unseals, it decrypts every object to what the agents uploaded: the segment that extends
    // c1 after the change of chain needs c2's key.
    const plaintexts = new Map([...first.chains, ...second.chains].flatMap((chain) => [...chain.plaintexts]));
    let decrypted = 0;
    for (const chain of report.agents.flatMap((agent) => agent.chains)) {
      const chainKeys = await Promise.all(
        report.agents
          .flatMap((agent) => agent.chains)
          .filter((other) => other.agent === chain.agent && other.database === chain.database)
          .map(async (other) =>
            unsealChainKey(encryption, await readVerifiedObject(storage, other.sealedKeyObject), masterKey),
          ),
      );
      for (const object of listedObjects(chain).slice(1)) {
        const plaintext = await decryptVerifiedObject(storage, encryption, object, chainKeys);
        expect(await bytesOf(plaintext)).toEqual(plaintexts.get(object.key));
        decrypted += 1;
      }
    }
    expect(decrypted).toBe(15);
  });

  it("needs only public keys to verify, as the server does", async () => {
    const { installation } = await repository();

    const report = await verifyRepository(installation.storage, {
      certificationKey: installation.certificationKey.verifyingKey,
      objects: "size",
    });

    expect(report.issues).toEqual([]);
  });
});

describe("the verification of a repository refuses", () => {
  const certificationKeyOf = (installation: TestInstallation) => installation.certificationKey.verifyingKey;

  it("an object that no index lists, and never uses it", async () => {
    const { installation, first } = await repository();
    const c2 = defined(first.chains[1]);
    const planted = "agent-1/orders/log/1/s4.c2";
    await installation.storage.put(
      planted,
      await bytesOf(await encryption.encrypt(streamOf(contentOf(5000, 13)), [c2.keys.publicKey])),
    );

    const report = await verifyRepository(installation.storage, { certificationKey: certificationKeyOf(installation) });

    expect(report.issues).toEqual([]);
    expect(report.unlisted).toContain(planted);
    expect(report.agents[0]?.chains.flatMap((chain) => listedObjects(chain).map((object) => object.key))).not.toContain(
      planted,
    );
  });

  it("an object that differs from its index, whatever changed in it", async () => {
    const { installation, first } = await repository();
    const segment = defined(defined(defined(first.chains[0]).index).segments[0]).object;
    const backup = defined(defined(defined(first.chains[2]).index).backups[0]).object;
    installation.storage.alter(segment.key, (bytes) => {
      bytes[100] = (bytes[100] ?? 0) ^ 1;
      return bytes;
    });
    installation.storage.alter(backup.key, (bytes) => bytes.subarray(0, 1000));

    const report = await verifyRepository(installation.storage, { certificationKey: certificationKeyOf(installation) });
    const quick = await verifyRepository(installation.storage, {
      certificationKey: certificationKeyOf(installation),
      objects: "size",
    });

    expect(kinds(report)).toEqual([`size-mismatch ${backup.key}`, `digest-mismatch ${segment.key}`]);
    // Without downloading, only the size tells.
    expect(kinds(quick)).toEqual([`size-mismatch ${backup.key}`]);
  });

  it("an index part signed by a key that the certification key did not certify, keeping the parts before it", async () => {
    const { installation, first } = await repository();
    const billing = defined(first.chains[2]);
    const forger = ChainIndexWriter.resume(defined(billing.index), SigningKey.generate());
    const part = forger.write([], at(20));
    await installation.storage.put(part.key, part.bytes);

    const report = await verifyRepository(installation.storage, { certificationKey: certificationKeyOf(installation) });

    expect(kinds(report)).toEqual([`invalid-signature ${part.key}`]);
    expect(report.unlisted).toContain(part.key);
    expect(report.agents[0]?.chains.find((chain) => chain.chain === "b1")?.parts).toBe(1);
  });

  it("an agent whose certificate another key signed, and everything it wrote", async () => {
    const { installation, first } = await repository();
    // Someone who writes in the bucket replaces the certificate with one for their own key, signed by their own key.
    const forger = SigningKey.generate();
    await installation.storage.put(
      agentKey(first.id),
      certifyAgent({ agent: first.id, signingKey: forger.verifyingKey, issued: at(30) }, forger),
    );
    // And adds an agent of their own, certified the same way.
    const intruder = agentId("agent-3");
    await installation.storage.put(
      agentKey(intruder),
      certifyAgent({ agent: intruder, signingKey: forger.verifyingKey, issued: at(30) }, forger),
    );

    const report = await verifyRepository(installation.storage, { certificationKey: certificationKeyOf(installation) });

    expect(kinds(report)).toEqual(["uncertified-agent agent-1/agent", "uncertified-agent agent-3/agent"]);
    expect(report.agents.map((agent) => agent.agent)).toEqual(["agent-2"]);
    expect(report.unlisted.filter((key) => key.startsWith("agent-1/"))).toHaveLength(
      installation.storage.keys().filter((key) => key.startsWith("agent-1/")).length,
    );
  });

  it("an installation's certification key derived from another master key", async () => {
    const { installation } = await repository();
    const other = await encryption.generateKeyPair();

    const report = await verifyRepository(installation.storage, {
      certificationKey: deriveCertificationKey(other.privateKey).verifyingKey,
    });

    expect(kinds(report)).toEqual(["uncertified-agent agent-1/agent", "uncertified-agent agent-2/agent"]);
    expect(report.agents).toEqual([]);
  });

  it("a sealed chain key that the master key does not open", async () => {
    const { installation, first } = await repository();
    const c1 = defined(first.chains[0]);
    const other = await encryption.generateKeyPair();
    const report = await verifyRepository(installation.storage, {
      certificationKey: certificationKeyOf(installation),
      master: { key: other.privateKey, encryption },
    });

    expect(kinds(report)).toContain(`chain-key-mismatch ${defined(c1.index).sealedKeyObject.key}`);
  });
});

describe("the verification of a repository notices", () => {
  it("a missing object, and a chain whose index is gone", async () => {
    const { installation, first } = await repository();
    const segment = defined(defined(defined(first.chains[2]).index).segments[0]).object;
    await installation.storage.delete(segment.key);
    for (const key of installation.storage.keys().filter((key) => key.startsWith("agent-1/orders/chains/c2/"))) {
      await installation.storage.delete(key);
    }

    const report = await verifyRepository(installation.storage, {
      certificationKey: installation.certificationKey.verifyingKey,
    });

    expect(kinds(report)).toEqual([
      "missing-index agent-1/orders/c2",
      `missing-object ${segment.key}`,
      // c1's last segment is encrypted with c2's key, which no verified index holds any more.
      "unknown-chain-key agent-1/orders/log/1/s2.c2",
    ]);
  });

  it("a missing object from the listing alone, without a request per object", async () => {
    const { installation, first } = await repository();
    const segment = defined(defined(defined(first.chains[2]).index).segments[0]).object;
    await installation.storage.delete(segment.key);
    const objectRequests: string[] = [];
    const counted: ObjectStorage = {
      put: (key, content) => installation.storage.put(key, content),
      get: (key) => {
        if (!key.includes("/index/") && !key.endsWith("/agent") && !key.includes("/states/")) objectRequests.push(key);
        return installation.storage.get(key);
      },
      stat: (key) => {
        objectRequests.push(key);
        return installation.storage.stat(key);
      },
      list: (prefix) => installation.storage.list(prefix),
      delete: (key) => installation.storage.delete(key),
    };

    const report = await verifyRepository(counted, {
      certificationKey: installation.certificationKey.verifyingKey,
      objects: "listed",
    });

    expect(kinds(report)).toEqual([`missing-object ${segment.key}`]);
    expect(objectRequests).toEqual([]);
  });

  it("an index rolled back to an older version, against what the agent's state records", async () => {
    const { installation, first } = await repository();
    const c2 = defined(first.chains[1]);
    const before = installation.storage.snapshot();
    await c2.uploadSegment("s4", contentOf(5000, 14), 12);
    const added = await c2.commit(12);
    await first.writeState(at(12));
    // Someone who writes in the bucket deletes the last part, the version the agent's state records.
    await installation.storage.delete(added);

    const report = await verifyRepository(installation.storage, {
      certificationKey: installation.certificationKey.verifyingKey,
    });

    expect(kinds(report)).toEqual(["rolled-back agent-1/orders/chains/c2/index/0000000000"]);
    expect(before.has(added)).toBe(false);
  });

  it("a state and an index rolled back together, against what the previous verification saw", async () => {
    const { installation, first } = await repository();
    const older = installation.storage.snapshot();
    const c2 = defined(first.chains[1]);
    await c2.uploadSegment("s4", contentOf(5000, 14), 12);
    const added = await c2.commit(12);
    const state = await first.writeState(at(12));
    const seen = await verifyRepository(installation.storage, {
      certificationKey: installation.certificationKey.verifyingKey,
      objects: "size",
    });
    // The state goes back to the older one under the same key: sixty states share one (docs/adr/0061).
    installation.storage.restore(older, [stateKey(state.agent, state.sequence), added]);

    const report = await verifyRepository(installation.storage, {
      certificationKey: installation.certificationKey.verifyingKey,
      known: seen.progress,
      objects: "size",
    });

    expect(kinds(report)).toEqual([
      "rolled-back agent-1/states/0000000000",
      "rolled-back agent-1/orders/chains/c2/index/0000000000",
    ]);
    // The progress keeps what was seen, so that the next verification notices it again.
    expect(report.progress).toEqual(seen.progress);
  });

  it("an agent whose every object is gone, against what the previous verification saw", async () => {
    const { installation } = await repository();
    const seen = await verifyRepository(installation.storage, {
      certificationKey: installation.certificationKey.verifyingKey,
      objects: "size",
    });
    for (const key of installation.storage.keys().filter((key) => key.startsWith("agent-2/"))) {
      await installation.storage.delete(key);
    }

    const report = await verifyRepository(installation.storage, {
      certificationKey: installation.certificationKey.verifyingKey,
      known: seen.progress,
      objects: "size",
    });

    expect(kinds(report)).toEqual(["missing-object agent-2", "missing-index agent-2/users/u1"]);
  });
});

/** A storage whose first listing ends, then lets `write` run before anything is read: an agent at work meanwhile. */
function writtenAfterListing(storage: ObjectStorage, write: () => Promise<unknown>): ObjectStorage {
  let written = false;
  return {
    put: (key, content) => storage.put(key, content),
    get: (key) => storage.get(key),
    stat: (key) => storage.stat(key),
    delete: (key) => storage.delete(key),
    async *list(prefix) {
      yield* storage.list(prefix);
      if (written) return;
      written = true;
      await write();
    },
  };
}

describe("the verification of a repository an agent writes in meanwhile (docs/adr/0023)", () => {
  it("does not take for a rollback a part stored after the listing, which the state read next counts", async () => {
    const { installation, first } = await repository();
    const c2 = defined(first.chains[1]);
    const listed = defined(c2.index).parts;
    const certificationKey = installation.certificationKey.verifyingKey;
    const storage = writtenAfterListing(installation.storage, async () => {
      await c2.uploadSegment("s4", contentOf(5000, 14), 12);
      await c2.commit(12);
      await first.writeState(at(12));
    });
    const partsOf = (report: RepositoryReport) =>
      report.agents.flatMap((agent) => agent.chains).find((chain) => chain.chain === c2.id)?.parts;

    const report = await verifyRepository(storage, { certificationKey, objects: "listed" });

    expect(report.issues).toEqual([]);
    // The index stays as the listing holds it, with the objects it can be checked against: the next one reads the rest.
    expect(partsOf(report)).toBe(listed);
    expect(report.progress.indexes["agent-1/orders/c2"]).toBe(listed + 1);
    const next = await verifyRepository(storage, {
      certificationKey,
      objects: "listed",
      known: report.progress,
      indexes: report.agents.flatMap((agent) => agent.chains),
    });
    expect(next.issues).toEqual([]);
    expect(partsOf(next)).toBe(listed + 1);
  });

  it("does not take for gone the index of a chain started after the listing, and notices it deleted later", async () => {
    const { installation, second } = await repository();
    const certificationKey = installation.certificationKey.verifyingKey;
    let part = "";
    const storage = writtenAfterListing(installation.storage, async () => {
      const u2 = await second.startChain("users", "u2");
      part = await u2.commit(12);
      await second.writeState(at(12));
    });

    const report = await verifyRepository(storage, { certificationKey, objects: "listed" });

    expect(report.issues).toEqual([]);
    expect(report.progress.indexes["agent-2/users/u2"]).toBe(1);
    await storage.delete(part);
    const next = await verifyRepository(storage, { certificationKey, objects: "listed", known: report.progress });
    expect(kinds(next)).toEqual(["missing-index agent-2/users/u2"]);
  });

  it("still reports a rollback when what is stored at the part's key does not verify", async () => {
    const { installation, first } = await repository();
    const c2 = defined(first.chains[1]);
    const storage = writtenAfterListing(installation.storage, async () => {
      await c2.uploadSegment("s4", contentOf(5000, 14), 12);
      const part = await c2.commit(12);
      await first.writeState(at(12));
      await installation.storage.put(part, contentOf(100, 15));
    });

    const report = await verifyRepository(storage, {
      certificationKey: installation.certificationKey.verifyingKey,
      objects: "listed",
    });

    expect(kinds(report)).toEqual(["rolled-back agent-1/orders/chains/c2/index/0000000000"]);
  });

  it("asks once for an index rolled back by several parts, and reports it", async () => {
    const { installation, first } = await repository();
    const c2 = defined(first.chains[1]);
    const removed: string[] = [];
    for (const minute of [12, 13, 14]) removed.push(await c2.commit(minute));
    await first.writeState(at(14));
    for (const key of removed) await installation.storage.delete(key);
    const asked: string[] = [];
    const storage: ObjectStorage = {
      ...writtenAfterListing(installation.storage, () => Promise.resolve()),
      get: (key) => {
        if (removed.includes(key)) asked.push(key);
        return installation.storage.get(key);
      },
    };

    const report = await verifyRepository(storage, {
      certificationKey: installation.certificationKey.verifyingKey,
      objects: "listed",
    });

    expect(kinds(report)).toEqual(["rolled-back agent-1/orders/chains/c2/index/0000000000"]);
    expect(asked).toEqual(removed.slice(0, 1));
  });
});

describe("the verification of the agents' states (docs/adr/0061)", () => {
  it("reads only the newest, and neither reads nor reports as unlisted the keys it superseded", async () => {
    const { installation, first } = await repository();
    let state = await first.writeState(at(11));
    // Two keys later: the agent wrote sixty states and more since.
    const later = { ...state, sequence: state.sequence + 130, written: at(12) };
    await installation.storage.put(stateKey(later.agent, later.sequence), writeAgentState(later, first.signingKey));
    state = later;

    const report = await verifyRepository(installation.storage, {
      certificationKey: installation.certificationKey.verifyingKey,
      objects: "size",
    });

    expect(report.issues).toEqual([]);
    // Unlisted: only the uploads of the current segment replaced, which the repository holds from the start.
    expect(report.unlisted.filter((key) => key.includes("/state"))).toEqual([]);
    expect(report.agents.find((agent) => agent.agent === "agent-1")?.state?.sequence).toBe(state.sequence);
    expect(report.progress.states["agent-1"]).toBe(state.sequence);
    expect(installation.storage.reads.get(stateKey(agentId("agent-1"), 0))).toBeUndefined();
  });

  it("reports a later key that does not verify, and keeps the newest state that does", async () => {
    const { installation, first } = await repository();
    const state = await first.writeState(at(11));
    const forged = stateKey(state.agent, state.sequence + 6_000);
    await installation.storage.put(forged, new TextEncoder().encode("not a state"));

    const report = await verifyRepository(installation.storage, {
      certificationKey: installation.certificationKey.verifyingKey,
      objects: "size",
    });

    expect(kinds(report)).toEqual([`invalid-document ${forged}`]);
    expect(report.agents.find((agent) => agent.agent === "agent-1")?.state?.sequence).toBe(state.sequence);
  });

  it("reads the state of an agent of an earlier version, under the key of the first layout", async () => {
    const { installation, first } = await repository();
    const state = await first.writeState(at(11));
    const key = stateKey(state.agent, state.sequence);
    const bytes = defined(installation.storage.bytes(key));
    await installation.storage.delete(key);
    await installation.storage.put(firstLayoutStateKey(state.agent), bytes);

    const report = await verifyRepository(installation.storage, {
      certificationKey: installation.certificationKey.verifyingKey,
      objects: "size",
    });

    expect(report.issues).toEqual([]);
    // Unlisted: only the uploads of the current segment replaced, which the repository holds from the start.
    expect(report.unlisted.filter((key) => key.includes("/state"))).toEqual([]);
    expect(report.agents.find((agent) => agent.agent === "agent-1")?.state).toEqual(state);
  });
});

describe("the verification of a repository, given the indexes of an earlier one", () => {
  const certificationKey = (installation: TestInstallation) => installation.certificationKey.verifyingKey;

  it("reads only the parts after each head, and gives what a whole verification gives", async () => {
    const { installation, first } = await repository();
    const earlier = await verifyRepository(installation.storage, {
      certificationKey: certificationKey(installation),
      objects: "size",
    });
    const c2 = defined(first.chains[1]);
    await c2.uploadSegment("s4", contentOf(5000, 14), 12);
    await c2.commit(12);
    await c2.uploadSegment("s5", contentOf(5000, 15), 13);
    await c2.commit(13);
    await first.writeState(at(13));

    installation.storage.reads.clear();
    const resumed = await verifyRepository(installation.storage, {
      certificationKey: certificationKey(installation),
      objects: "size",
      indexes: earlier.agents.flatMap((agent) => agent.chains),
    });
    const partsRead = [...installation.storage.reads.keys()].filter((key) => key.includes("/index/"));
    const whole = await verifyRepository(installation.storage, {
      certificationKey: certificationKey(installation),
      objects: "size",
    });

    expect(resumed).toEqual(whole);
    expect(resumed.issues).toEqual([]);
    // The head of each index, to check it is unchanged, then c2's two new parts.
    expect(partsRead.sort()).toEqual([
      "agent-1/billing/chains/b1/index/0000000000",
      "agent-1/orders/chains/c1/index/0000000003",
      "agent-1/orders/chains/c2/index/0000000001",
      "agent-1/orders/chains/c2/index/0000000002",
      "agent-1/orders/chains/c2/index/0000000003",
      "agent-2/users/chains/u1/index/0000000000",
    ]);
  });

  it("reads an index from its first part when its head changed, and notices a part deleted since", async () => {
    const { installation, first } = await repository();
    const c2 = defined(first.chains[1]);
    await c2.uploadSegment("s4", contentOf(5000, 14), 12);
    const head = await c2.commit(12);
    const earlier = await verifyRepository(installation.storage, {
      certificationKey: certificationKey(installation),
      objects: "size",
    });
    const indexes = earlier.agents.flatMap((agent) => agent.chains);
    installation.storage.alter(head, (bytes) => {
      bytes[10] = (bytes[10] ?? 0) ^ 0x01;
      return bytes;
    });

    const changed = await verifyRepository(installation.storage, {
      certificationKey: certificationKey(installation),
      objects: "size",
      indexes,
    });
    const whole = await verifyRepository(installation.storage, {
      certificationKey: certificationKey(installation),
      objects: "size",
    });
    expect(changed.agents).toEqual(whole.agents);
    expect(kinds(whole)).toEqual([`invalid-signature ${head}`]);
    // The indexes given count as seen, as the progress of a verification does: the part refused is a step back.
    expect(kinds(changed)).toEqual([
      `invalid-signature ${head}`,
      "rolled-back agent-1/orders/chains/c2/index/0000000000",
    ]);

    await installation.storage.delete(head);
    const deleted = await verifyRepository(installation.storage, {
      certificationKey: certificationKey(installation),
      objects: "size",
      indexes,
    });
    expect(kinds(deleted)).toEqual(["rolled-back agent-1/orders/chains/c2/index/0000000000"]);
  });

  it("reads an index from its first part when the agent signed another part at the number of the head", async () => {
    const { installation, first } = await repository();
    const c2 = defined(first.chains[1]);
    const beforeHead = defined(c2.index);
    await c2.uploadSegment("s4", contentOf(5000, 14), 12);
    await c2.commit(12);
    const earlier = await verifyRepository(installation.storage, {
      certificationKey: certificationKey(installation),
      objects: "size",
    });
    // The agent, restarted from an older reading of its index, signs another part in place of the head.
    const other = ChainIndexWriter.resume(beforeHead, first.signingKey).write([], at(13));
    await installation.storage.put(other.key, other.bytes);

    const resumed = await verifyRepository(installation.storage, {
      certificationKey: certificationKey(installation),
      objects: "size",
      indexes: earlier.agents.flatMap((agent) => agent.chains),
    });
    const whole = await verifyRepository(installation.storage, {
      certificationKey: certificationKey(installation),
      objects: "size",
    });

    // The stored index no longer lists s4: a reading that kept the earlier index would still use it.
    expect(whole.unlisted).toContain("agent-1/orders/log/1/s4.c2");
    expect(resumed).toEqual(whole);
  });

  it("reads an index from its first part when its stored head is not signed by the agent's key", async () => {
    // Indexes verified in another installation whose agent has the same identifiers, its parts copied into this one.
    const here = await TestInstallation.create();
    const elsewhere = await TestInstallation.create();
    for (const installation of [here, elsewhere]) {
      const chain = await (await installation.installAgent("agent-1")).startChain("orders", "c1");
      await chain.uploadBackup(0, contentOf(10_000, 1), 0);
      await chain.commit(1);
      await chain.uploadSegment("s1", contentOf(5000, 2), 2);
      await chain.commit(2);
    }
    const foreign = await verifyRepository(elsewhere.storage, {
      certificationKey: certificationKey(elsewhere),
      objects: "size",
    });
    for (const key of elsewhere.storage.keys().filter((key) => key.includes("/index/"))) {
      await here.storage.put(key, defined(elsewhere.storage.bytes(key)));
    }

    const resumed = await verifyRepository(here.storage, {
      certificationKey: certificationKey(here),
      objects: "size",
      indexes: foreign.agents.flatMap((agent) => agent.chains),
    });

    expect(kinds(resumed)).toContain("invalid-signature agent-1/orders/chains/c1/index/0000000000");
    expect(resumed.agents.flatMap((agent) => agent.chains)).toEqual([]);
  });
});

describe("the verification of a repository refuses a log object encrypted with the key of an earlier chain", () => {
  it("even two chains back, which the index alone cannot tell", async () => {
    const installation = await TestInstallation.create();
    const agent = await installation.installAgent("agent-1");
    const c0 = await agent.startChain("orders", "c0");
    await c0.uploadBackup(0, contentOf(10_000, 1), 0);
    await c0.commit(1);
    const c1 = await agent.startChain("orders", "c1", { previousChain: c0.id });
    await c1.uploadBackup(0, contentOf(10_000, 2), 2);
    await c1.commit(3);
    const c2 = await agent.startChain("orders", "c2", { previousChain: c1.id });
    await c2.uploadBackup(0, contentOf(10_000, 3), 4);
    const segment = await c2.uploadSegment("s9", contentOf(5000, 4), 5, { encryptedWith: c0 });
    await c2.commit(5);
    // And one encrypted with the key of the next chain, which is the rule.
    await c0.uploadSegment("s8", contentOf(5000, 5), 6, { encryptedWith: c1 });
    await c0.commit(6);

    const report = await verifyRepository(installation.storage, {
      certificationKey: installation.certificationKey.verifyingKey,
    });

    expect(segment.encryptedWith).toBe("c0");
    expect(kinds(report)).toEqual(["invalid-document agent-1/orders/log/1/s9.c0"]);
  });
});

describe("the limits of the verification, which the ADR states", () => {
  it("without memory, a state and an index rolled back together look like an agent that stopped writing", async () => {
    const { installation, first } = await repository();
    const older = installation.storage.snapshot();
    const c2 = defined(first.chains[1]);
    await c2.uploadSegment("s4", contentOf(5000, 14), 12);
    const added = await c2.commit(12);
    const state = await first.writeState(at(12));
    installation.storage.restore(older, [stateKey(state.agent, state.sequence), added]);

    const report = await verifyRepository(installation.storage, {
      certificationKey: installation.certificationKey.verifyingKey,
      objects: "size",
    });

    // Nothing is refused: every document left is genuine. The state's time is the only sign, an agent gone silent.
    expect(report.issues).toEqual([]);
    expect(report.agents[0]?.state?.written).toEqual(at(11));
  });

  it("without memory, an agent whose every object is gone is not seen at all", async () => {
    const { installation } = await repository();
    for (const key of installation.storage.keys().filter((key) => key.startsWith("agent-2/"))) {
      await installation.storage.delete(key);
    }

    const report = await verifyRepository(installation.storage, {
      certificationKey: installation.certificationKey.verifyingKey,
      objects: "size",
    });

    expect(report.issues).toEqual([]);
    expect(report.agents.map((agent) => agent.agent)).toEqual(["agent-1"]);
  });
});

import { describe, expect, it } from "vitest";

import { type ChangeTimes, changeTimes, lineage, logPosition } from "../seams/engine.js";
import { timeRange } from "../seams/values.js";
import { SigningKey } from "../trust/signing-keys.js";
import {
  type BackupEntry,
  type ChainHeader,
  type ChainIndex,
  ChainIndexWriter,
  continueChainIndex,
  findListedObject,
  type IndexEntry,
  listedObjects,
  readChainIndex,
  segmentObjects,
  type StoredIndexPart,
} from "./chain-index.js";
import { digestOf } from "./digest.js";
import { writeSignedDocument } from "./signed-document.js";
import { RepositoryError } from "./errors.js";
import { agentId, chainId, databaseId } from "./layout.js";
import { at, encryption, defined } from "./repository.test-support.js";

const identity = { agent: agentId("agent-1"), database: databaseId("orders"), chain: chainId("c1") };
const next = chainId("c2");
const digest = digestOf(new Uint8Array([1]));

async function header(): Promise<ChainHeader> {
  return {
    engine: { name: "fake", version: "1" },
    lineage: lineage("1"),
    chainKey: (await encryption.generateKeyPair()).publicKey,
    sealedKey: { size: 10, digest },
    previousChain: chainId("c0"),
    databaseName: "orders",
    platform: { name: "a-platform", id: "opaque-id" },
  };
}

const facts = { size: 100, digest, encryptedWith: identity.chain };

function backup(number: number): BackupEntry {
  return {
    place: "backup",
    number,
    kind: number === 0 ? "full" : "incremental",
    form: "physical",
    start: logPosition(`0/${String(number)}`),
    end: logPosition(`0/${String(number)}F`),
    times: timeRange(at(number), at(number + 1)),
    ...facts,
  };
}

function segment(
  name: string,
  options: { upload?: number; encryptedWith?: string; changes?: ChangeTimes } = {},
): IndexEntry {
  const common = {
    name,
    start: logPosition(`1/${name}`),
    end: logPosition(`1/${name}F`),
    received: timeRange(at(1), at(2)),
    ...facts,
    encryptedWith: chainId(options.encryptedWith ?? identity.chain),
    ...(options.changes === undefined ? {} : { changes: options.changes }),
  };
  return options.upload === undefined
    ? { place: "segment", ...common }
    : { place: "current-segment", upload: options.upload, ...common };
}

/** An upload of the current segment that ends at `end`: whole, or with `from` a piece. */
function upload(
  name: string,
  number: number,
  end: string,
  options: { from?: string; encryptedWith?: string; start?: string } = {},
): IndexEntry {
  return {
    place: "current-segment",
    name,
    upload: number,
    ...(options.from === undefined ? {} : { from: logPosition(options.from) }),
    start: logPosition(options.start ?? `1/${name}`),
    end: logPosition(end),
    received: timeRange(at(1), at(2)),
    ...facts,
    encryptedWith: chainId(options.encryptedWith ?? identity.chain),
  };
}

function refusal(write: () => unknown): RepositoryError {
  try {
    write();
  } catch (error) {
    if (error instanceof RepositoryError) {
      return error;
    }
    throw error;
  }
  throw new Error("Accepted.");
}

describe("the index of a chain", () => {
  it("adds parts, each naming the digest of the one before, and reads back as the writer sees it", async () => {
    const key = SigningKey.generate();
    const writer = ChainIndexWriter.start(identity, await header(), key);
    const parts: StoredIndexPart[] = [];
    for (const entries of [[backup(0), { place: "basis", number: 0, ...facts } as const], [segment("s1")], []]) {
      const part = writer.write(entries, at(parts.length));
      parts.push(part);
    }

    expect(parts.map((part) => part.key)).toEqual([
      "agent-1/orders/chains/c1/index/0000000000",
      "agent-1/orders/chains/c1/index/0000000001",
      "agent-1/orders/chains/c1/index/0000000002",
    ]);
    const second = JSON.parse(new TextDecoder().decode(parts[1]?.bytes).split("\n")[0] ?? "") as {
      previous: string;
      header?: unknown;
    };
    expect(second.previous).toBe(digestOf(parts[0]?.bytes ?? new Uint8Array()));
    expect(second.header).toBeUndefined();

    const { index, refusal: refused } = readChainIndex(parts, identity, key.verifyingKey);
    expect(refused).toBeUndefined();
    expect(index).toMatchObject({
      ...(await Promise.resolve({})),
      agent: "agent-1",
      database: "orders",
      chain: "c1",
      previousChain: "c0",
      databaseName: "orders",
      platform: { name: "a-platform", id: "opaque-id" },
      parts: 3,
      closed: false,
      written: at(2),
    });
    expect(index?.backups[0]?.object.key).toBe("agent-1/orders/chains/c1/backup-0");
    expect(index?.backups[0]?.basis?.key).toBe("agent-1/orders/chains/c1/backup-0.basis");
    expect(index?.segments.map((entry) => entry.object.key)).toEqual(["agent-1/orders/log/1/s1.c1"]);
    expect(listedObjects(defined(index)).map((object) => object.key)).toEqual([
      "agent-1/orders/chains/c1/key",
      "agent-1/orders/chains/c1/backup-0",
      "agent-1/orders/chains/c1/backup-0.basis",
      "agent-1/orders/log/1/s1.c1",
    ]);
    expect(index?.head).toBe(digestOf(parts[2]?.bytes ?? new Uint8Array()));
  });

  it("keeps the last upload of the current segment, which may be encrypted with the next chain's key", async () => {
    const key = SigningKey.generate();
    const writer = ChainIndexWriter.start(identity, await header(), key);
    writer.write([backup(0), segment("s1", { upload: 0 })], at(0));
    writer.write([segment("s1", { upload: 1 })], at(1));
    writer.write([segment("s1", { upload: 2, encryptedWith: next })], at(2));
    const index = defined(writer.index);

    expect(index.segments).toHaveLength(1);
    expect(index.segments[0]).toMatchObject({ complete: false, upload: 2 });
    expect(index.segments[0]?.object).toEqual({
      key: "agent-1/orders/log/1/s1.c2.current-2",
      size: 100,
      digest,
      encryptedWith: "c2",
      // When the part that listed it was written: the object was stored by then.
      listed: at(2),
    });
    // The earlier uploads are no longer listed: they await deletion, and are never used.
    expect(findListedObject(index, "agent-1/orders/log/1/s1.c1.current-1")).toBeUndefined();

    writer.write([segment("s1", { encryptedWith: next })], at(3));
    const complete = defined(writer.index);
    expect(complete.segments).toHaveLength(1);
    expect(complete.segments[0]).toMatchObject({ complete: true, object: { key: "agent-1/orders/log/1/s1.c2" } });
  });

  it("lists a current segment uploaded in pieces: its last whole upload, then the pieces after it", async () => {
    const key = SigningKey.generate();
    const writer = ChainIndexWriter.start(identity, await header(), key);
    const parts: StoredIndexPart[] = [writer.write([backup(0), upload("s1", 0, "1/s1-a")], at(0))];
    parts.push(writer.write([upload("s1", 1, "1/s1-b", { from: "1/s1-a" })], at(1)));
    // A piece that holds no change proves later change times only.
    parts.push(writer.write([upload("s1", 2, "1/s1-b", { from: "1/s1-b" })], at(2)));
    const index = defined(writer.index);
    const listed = defined(index.segments[0]);
    expect(listed).toMatchObject({ start: "1/s1", end: "1/s1-b", complete: false, upload: 2 });
    expect(segmentObjects(listed).map((object) => [object.key, object.listed])).toEqual([
      ["agent-1/orders/log/1/s1.c1.current-0", at(0)],
      ["agent-1/orders/log/1/s1.c1.current-1", at(1)],
      ["agent-1/orders/log/1/s1.c1.current-2", at(2)],
    ]);
    expect(listedObjects(index).map((object) => object.key)).toContain("agent-1/orders/log/1/s1.c1.current-0");

    // The piece records where it starts; a whole upload does not.
    const entries = parts.map(
      (part) =>
        (JSON.parse(new TextDecoder().decode(part.bytes).split("\n")[0] ?? "") as { entries: { from?: string }[] })
          .entries,
    );
    expect(entries.map((list) => list.map((entry) => entry.from))).toEqual([
      [undefined, undefined],
      ["1/s1-a"],
      ["1/s1-b"],
    ]);
    const read = readChainIndex(parts, identity, key.verifyingKey);
    expect(read.refusal).toBeUndefined();
    expect(read.index).toEqual(index);

    // A whole upload replaces the pieces, which a later piece follows; the complete segment replaces them all.
    writer.write([upload("s1", 3, "1/s1-c")], at(3));
    expect(defined(writer.index).segments[0]?.pieces).toBeUndefined();
    expect(findListedObject(defined(writer.index), "agent-1/orders/log/1/s1.c1.current-1")).toBeUndefined();
    writer.write([upload("s1", 4, "1/s1-d", { from: "1/s1-c" })], at(4));
    expect(defined(writer.index).segments[0]?.pieces?.map((object) => object.key)).toEqual([
      "agent-1/orders/log/1/s1.c1.current-3",
    ]);
    writer.write([segment("s1")], at(5));
    const complete = defined(defined(writer.index).segments[0]);
    expect(complete.pieces).toBeUndefined();
    expect(segmentObjects(complete).map((object) => object.key)).toEqual(["agent-1/orders/log/1/s1.c1"]);
  });

  it("refuses a piece that does not follow, under the same key, an upload of its segment it lists", async () => {
    const writer = ChainIndexWriter.start(identity, await header(), SigningKey.generate());
    writer.write([backup(0)], at(0));
    const cases: [readonly IndexEntry[], RegExp][] = [
      [[upload("p1", 0, "1/p1-a", { from: "1/p1" })], /follows no upload of it/u],
      [[upload("p2", 0, "1/p2-a"), upload("p2", 1, "1/p2-b", { from: "1/p2-x" })], /does not start where/u],
      [
        [upload("p3", 0, "1/p3-a"), upload("p3", 1, "1/p3-b", { from: "1/p3-a", start: "1/p3-elsewhere" })],
        /does not start where/u,
      ],
      [[upload("p4", 0, "1/p4-a"), upload("p4", 1, "1/p4-b", { from: "1/p4-a", encryptedWith: next })], /another key/u],
      [[segment("p5"), upload("p5", 1, "1/p5-b", { from: "1/p5F" })], /already complete/u],
      [[upload("p6", 1, "1/p6-a"), upload("p6", 1, "1/p6-b", { from: "1/p6-a" })], /not newer/u],
    ];
    for (const [entries, problem] of cases) {
      expect(refusal(() => writer.write(entries, at(1))).message).toMatch(problem);
    }
    expect(defined(writer.index).segments).toEqual([]);
  });

  it("refuses, read back, where a piece starts on a complete segment", async () => {
    const key = SigningKey.generate();
    const writer = ChainIndexWriter.start(identity, await header(), key);
    const part = writer.write([backup(0), segment("s1")], at(0));
    const payload = JSON.parse(new TextDecoder().decode(part.bytes).split("\n")[0] ?? "") as Record<string, unknown> & {
      entries: Record<string, unknown>[];
    };
    const { format: _format, type: _type, ...document } = payload;
    const second = defined(document.entries[1]);
    second.from = "1/s1";
    const forged = writeSignedDocument("index-part", document, key);
    const reading = readChainIndex([{ ...part, bytes: forged }], identity, key.verifyingKey);
    expect(reading.refusal?.kind).toBe("invalid-document");
    expect(reading.index).toBeUndefined();
  });

  it("refuses what breaks its rules, and changes nothing then", async () => {
    const writer = ChainIndexWriter.start(identity, await header(), SigningKey.generate());
    const cases: (readonly IndexEntry[])[] = [
      [backup(1)],
      [{ ...backup(0), kind: "incremental" }],
      [{ ...backup(0), encryptedWith: next }],
      [{ place: "basis", number: 0, ...facts }],
      [segment("s1"), segment("s1")],
      [segment("s1"), segment("s1", { upload: 3 })],
      [segment("s2", { upload: 3 }), segment("s2", { upload: 3 })],
      [{ ...segment("s3"), size: -1 }],
      [segment("x".repeat(300))],
      // The log goes on with the key of a later chain, never of the one before.
      [segment("s4", { encryptedWith: "c0" })],
    ];
    for (const [position, entries] of cases.entries()) {
      expect({ position, kind: refusal(() => writer.write(entries, at(0))).kind }).toEqual({
        position,
        kind: "invalid-document",
      });
    }
    const closed = writer.write([backup(0)], at(1), true);
    expect(closed.key).toBe("agent-1/orders/chains/c1/index/0000000000");
    expect(writer.index?.closed).toBe(true);
    expect(refusal(() => writer.write([], at(2))).message).toMatch(/closed the index/u);
  });

  it("forgets the entries of a part it refused, as readers never see them", async () => {
    const key = SigningKey.generate();
    const writer = ChainIndexWriter.start(identity, await header(), key);
    const parts: StoredIndexPart[] = [writer.write([backup(0), segment("s1", { upload: 0 })], at(0))];
    const before = defined(writer.index);

    // A segment, an upload, then a backup out of order: the part is refused after the first two entries applied.
    expect(refusal(() => writer.write([segment("a"), segment("s1", { upload: 1 }), backup(5)], at(1))).kind).toBe(
      "invalid-document",
    );
    expect(writer.index).toEqual(before);

    // The same entries, in a part that is valid: the writer does not remember them from the refused part.
    parts.push(writer.write([segment("a"), segment("s1", { upload: 1 })], at(1)));
    const read = readChainIndex(parts, identity, key.verifyingKey);
    expect(read.refusal).toBeUndefined();
    expect(read.index).toEqual(writer.index);
    expect(read.index?.segments.map((entry) => [entry.name, entry.upload])).toEqual([
      ["s1", 1],
      ["a", undefined],
    ]);
  });

  it("reads back the change times of a segment, with or without their start", async () => {
    const key = SigningKey.generate();
    const writer = ChainIndexWriter.start(identity, await header(), key);
    const parts = [
      writer.write([backup(0), segment("s1", { changes: changeTimes(at(2)) })], at(0)),
      writer.write([segment("s2", { changes: changeTimes(at(3), at(2)) })], at(1)),
      writer.write([segment("s3", { upload: 0, changes: changeTimes(at(4)) })], at(2)),
    ];
    const written = writer.index;
    const entries = (
      JSON.parse(new TextDecoder().decode(parts[0]?.bytes).split("\n")[0] ?? "") as {
        entries: { changes?: unknown }[];
      }
    ).entries;
    expect(entries[1]?.changes).toEqual({ end: at(2).toISOString() });

    const { index, refusal: refused } = readChainIndex(parts, identity, key.verifyingKey);
    expect(refused).toBeUndefined();
    expect(index).toEqual(written);
    expect(index?.segments.map((entry) => entry.changes)).toEqual([
      { end: at(2) },
      { start: at(2), end: at(3) },
      { end: at(4) },
    ]);
  });

  it("keeps the latest change times any version of a segment proves", async () => {
    const key = SigningKey.generate();
    const writer = ChainIndexWriter.start(identity, await header(), key);
    const parts = [
      writer.write([backup(0), segment("s1", { upload: 0, changes: changeTimes(at(4), at(2)) })], at(0)),
      // Longer, after a restart of the capture, but without change times: those of the upload before still hold.
      writer.write([segment("s1", { upload: 1 })], at(1)),
      // A version that proves an earlier end does not take the later one back.
      writer.write([segment("s1", { upload: 2, changes: changeTimes(at(3)) })], at(2)),
      writer.write([segment("s1", { changes: changeTimes(at(5)) })], at(3)),
    ];
    const seen: unknown[] = [];
    for (let count = 1; count <= parts.length; count++) {
      const { index, refusal: refused } = readChainIndex(parts.slice(0, count), identity, key.verifyingKey);
      expect(refused).toBeUndefined();
      seen.push(index?.segments.map((entry) => [entry.upload, entry.changes]));
    }
    expect(seen).toEqual([
      [[0, { start: at(2), end: at(4) }]],
      [[1, { start: at(2), end: at(4) }]],
      [[2, { start: at(2), end: at(4) }]],
      [[undefined, { start: at(2), end: at(5) }]],
    ]);
    expect(writer.index?.segments[0]?.changes).toEqual({ start: at(2), end: at(5) });
  });

  it("refuses change times that end before they start, written or forged", async () => {
    const key = SigningKey.generate();
    const reversed = { start: at(3), end: at(2) };
    const writer = ChainIndexWriter.start(identity, await header(), key);
    expect(refusal(() => writer.write([backup(0), segment("s1", { changes: reversed })], at(0))).message).toMatch(
      /change times that end before they start/u,
    );

    // A part the agent's key signed, its change times reversed after the writer checked them.
    const part = writer.write([backup(0), segment("s1", { changes: changeTimes(at(3), at(2)) })], at(0));
    const payload = JSON.parse(new TextDecoder().decode(part.bytes).split("\n")[0] ?? "") as Record<string, unknown> & {
      entries: { changes?: { start?: string; end: string } }[];
    };
    const { format: _format, type: _type, ...document } = payload;
    const second = document.entries[1];
    if (second !== undefined) {
      second.changes = { start: at(3).toISOString(), end: at(2).toISOString() };
    }
    const forged = writeSignedDocument("index-part", document, key);
    const reading = readChainIndex([{ ...part, bytes: forged }], identity, key.verifyingKey);
    expect(reading.refusal?.kind).toBe("invalid-document");
    expect(reading.refusal?.message).toMatch(/changes ends before it starts/u);
    expect(reading.index).toBeUndefined();
  });

  it("stops at the first part refused, and keeps the parts before it", async () => {
    const key = SigningKey.generate();
    const writer = ChainIndexWriter.start(identity, await header(), key);
    const parts: StoredIndexPart[] = [writer.write([backup(0)], at(0)), writer.write([segment("s1")], at(1))];
    // A third part, signed by a key the agent does not have, as someone who writes in the bucket could.
    const forged = ChainIndexWriter.resume(
      defined(readChainIndex(parts, identity, key.verifyingKey).index),
      SigningKey.generate(),
    );
    const third = forged.write([segment("s-forged")], at(2));

    const reading = readChainIndex([...parts, third], identity, key.verifyingKey);

    expect(reading.refusal?.kind).toBe("invalid-signature");
    expect(reading.refusal?.key).toBe("agent-1/orders/chains/c1/index/0000000002");
    expect(reading.index?.parts).toBe(2);
    expect(reading.index?.segments.map((entry) => entry.name)).toEqual(["s1"]);
  });

  it("refuses a part that does not follow the one before, or sits in another chain's folder", async () => {
    const key = SigningKey.generate();
    const first = ChainIndexWriter.start(identity, await header(), key);
    const other = ChainIndexWriter.start(identity, await header(), key);
    const a0 = first.write([backup(0)], at(0));
    first.write([segment("s1")], at(1));
    const b0 = other.write([backup(0)], at(0));
    const b1 = other.write([segment("s2")], at(1));

    // Part 1 of another index of the same chain names another part 0.
    expect(readChainIndex([a0, b1], identity, key.verifyingKey).refusal?.message).toMatch(/previous/u);
    // A gap in the numbering.
    expect(
      readChainIndex([b0, { ...b1, key: b1.key.replace("0001", "0002") }], identity, key.verifyingKey).refusal?.kind,
    ).toBe("missing-object");
    // The same part read as another chain's.
    const elsewhere = { ...identity, chain: next };
    expect(
      readChainIndex([{ ...a0, key: a0.key.replace("/c1/", "/c2/") }], elsewhere, key.verifyingKey).refusal?.kind,
    ).toBe("invalid-document");
    // The part of orders/c1 copied under billing/chains/c1/: the entries alone would pass, the folder does not.
    const billing = { ...identity, database: databaseId("billing") };
    const copied = readChainIndex(
      [{ ...a0, key: a0.key.replace("/orders/", "/billing/") }],
      billing,
      key.verifyingKey,
    ).refusal;
    expect(copied?.kind).toBe("invalid-document");
    expect(copied?.message).toMatch(/folder holding the part/u);
    // No part at all is no index.
    expect(readChainIndex([], identity, key.verifyingKey)).toEqual({});
  });

  it("resumes after a restart from what it reads back", async () => {
    const key = SigningKey.generate();
    const writer = ChainIndexWriter.start(identity, await header(), key);
    const parts: StoredIndexPart[] = [writer.write([backup(0), segment("s1", { upload: 4 })], at(0))];
    const resumed = ChainIndexWriter.resume(defined(readChainIndex(parts, identity, key.verifyingKey).index), key);

    expect(refusal(() => resumed.write([segment("s1", { upload: 4 })], at(1))).kind).toBe("invalid-document");
    parts.push(resumed.write([segment("s1", { upload: 5 }), backup(1)], at(1)));

    const { index, refusal: refused } = readChainIndex(parts, identity, key.verifyingKey);
    expect(refused).toBeUndefined();
    expect(index?.backups.map((entry) => entry.kind)).toEqual(["full", "incremental"]);
    expect(index?.segments[0]?.upload).toBe(5);
  });

  it("refuses a part read after the part that closed the index", async () => {
    const key = SigningKey.generate();
    const writer = ChainIndexWriter.start(identity, await header(), key);
    const closed = writer.write([backup(0)], at(0), true);
    const closedIndex = defined(writer.index);
    // The agent's key could sign a part after it: the reader refuses it all the same.
    const reopened = ChainIndexWriter.resume({ ...closedIndex, closed: false }, key);
    const after = reopened.write([segment("s1")], at(1));

    const reading = readChainIndex([closed, after], identity, key.verifyingKey);

    expect(reading.refusal).toMatchObject({ kind: "invalid-document", key: after.key });
    expect(reading.refusal?.message).toMatch(/closed the index/u);
    expect(reading.index).toEqual(closedIndex);
  });

  it("undoes the entries of a part refused halfway, and keeps the index of the parts before it", async () => {
    const key = SigningKey.generate();
    const writer = ChainIndexWriter.start(identity, await header(), key);
    const parts: StoredIndexPart[] = [writer.write([backup(0), segment("s1"), segment("s2", { upload: 0 })], at(0))];
    const before = defined(readChainIndex(parts, identity, key.verifyingKey).index);
    // A part the agent's key signed, that a newer upload, a new segment and then a segment listed twice make invalid.
    const forger = ChainIndexWriter.resume({ ...before, segments: [] }, key);
    parts.push(forger.write([backup(1), segment("s2", { upload: 1 }), segment("s9"), segment("s1")], at(1), true));

    const reading = readChainIndex(parts, identity, key.verifyingKey);

    expect(reading.refusal?.message).toMatch(/complete segment twice/u);
    expect(reading.index).toEqual(before);
  });

  it("continues from an index already read, as a reading from the first part does", async () => {
    const key = SigningKey.generate();
    const writer = ChainIndexWriter.start(identity, await header(), key);
    const parts: StoredIndexPart[] = [
      writer.write([backup(0), segment("s1", { upload: 0 })], at(0)),
      writer.write([segment("s1", { upload: 1 })], at(1)),
      writer.write([segment("s1"), backup(1)], at(2)),
      writer.write([segment("s2", { upload: 0 })], at(3)),
      writer.write([segment("s2", { encryptedWith: next })], at(4), true),
    ];
    const whole = readChainIndex(parts, identity, key.verifyingKey);
    expect(whole.refusal).toBeUndefined();

    for (let read = 1; read < parts.length; read++) {
      const start = defined(readChainIndex(parts.slice(0, read), identity, key.verifyingKey).index);
      expect(continueChainIndex(start, parts.slice(read), key.verifyingKey)).toEqual(whole);
    }
    // Nothing new: the same index.
    expect(continueChainIndex(defined(whole.index), [], key.verifyingKey)).toEqual(whole);
  });

  it("refuses to continue with a part that does not follow the head of the index it continues", async () => {
    const key = SigningKey.generate();
    const first = ChainIndexWriter.start(identity, await header(), key);
    const other = ChainIndexWriter.start(identity, await header(), key);
    const read = readChainIndex([first.write([backup(0)], at(0))], identity, key.verifyingKey);
    const start = defined(read.index);
    other.write([backup(0)], at(0));
    const foreign = other.write([segment("s1")], at(1));
    const later = first.write([segment("s1")], at(1));
    const latest = first.write([segment("s2")], at(2));

    // Part 1 of another index of the chain: its previous part is not the head.
    const forked = continueChainIndex(start, [foreign], key.verifyingKey);
    expect(forked.refusal?.message).toMatch(/previous/u);
    expect(forked.index).toEqual(start);
    // A part skipped: the next one given is not the one after the head.
    expect(continueChainIndex(start, [latest], key.verifyingKey).refusal?.kind).toBe("missing-object");
    // A part read again: part 0 does not follow part 0.
    const again = continueChainIndex(
      defined(continueChainIndex(start, [later], key.verifyingKey).index),
      [later],
      key.verifyingKey,
    );
    expect(again.refusal?.kind).toBe("missing-object");
  });

  it("gives the index of the parts written, built once after each part", async () => {
    const writer = ChainIndexWriter.start(identity, await header(), SigningKey.generate());
    expect(writer.index).toBeUndefined();
    const part = writer.write([backup(0)], at(0));
    const first: ChainIndex = defined(writer.index);
    writer.write([segment("s1")], at(1));

    // A part is what is stored, and nothing more: a copy of it is the whole of it.
    expect(Object.keys({ ...part })).toEqual(["key", "bytes", "digest"]);
    expect(first.parts).toBe(1);
    expect(writer.index).toBe(writer.index);
    expect(writer.index?.parts).toBe(2);
    expect(writer.index?.segments.map((entry) => entry.name)).toEqual(["s1"]);
  });
});

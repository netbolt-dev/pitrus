import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ageStreamEncryption,
  digestOf,
  type FetchedObject,
  type KeyPair,
  type ObjectStorage,
  RESTORE_FETCH_VARIABLES,
  restoreInputsBytes,
  type WorkFile,
} from "@pitrus/core";
import { MemoryObjectStorage } from "@pitrus/core/testing";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { restoreFetch } from "./restore-fetch.js";

const STORAGE_ENVIRONMENT = {
  PITRUS_S3_ENDPOINT: "https://storage.invalid",
  PITRUS_S3_REGION: "garage",
  PITRUS_S3_BUCKET: "backups",
  PITRUS_S3_ACCESS_KEY: "access-key-of-the-test",
  PITRUS_S3_SECRET_KEY: "secret-key-of-the-test",
};

async function bytesOf(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/** Encrypts a content to a chain's key and stores it, as the agent does; returns its record. */
async function stored(
  storage: MemoryObjectStorage,
  chain: string,
  pair: KeyPair,
  file: string,
  content: string | Uint8Array,
): Promise<FetchedObject> {
  const plaintext = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const ciphertext = await bytesOf(await ageStreamEncryption.encrypt(streamOf(plaintext), [pair.publicKey]));
  const key = `chains/${chain}/${file}.age`;
  await storage.put(key, ciphertext);
  return { file, key, size: ciphertext.length, digest: digestOf(ciphertext), encryptedWith: chain as never };
}

const INPUTS_KEY = "restores/p1/inputs";

/** Writes a restore's inputs as the procedure does, and gives the variables that name them in the job. */
async function inputsOf(
  storage: MemoryObjectStorage,
  objects: readonly FetchedObject[],
  files: readonly WorkFile[] = [],
  key = INPUTS_KEY,
): Promise<Record<string, string>> {
  const bytes = restoreInputsBytes({ objects, files });
  await storage.put(key, bytes);
  return {
    [RESTORE_FETCH_VARIABLES.inputsKey]: key,
    [RESTORE_FETCH_VARIABLES.inputsSize]: String(bytes.length),
    [RESTORE_FETCH_VARIABLES.inputsDigest]: digestOf(bytes),
  };
}

let first: KeyPair;
let second: KeyPair;
beforeAll(async () => {
  [first, second] = await Promise.all([ageStreamEncryption.generateKeyPair(), ageStreamEncryption.generateKeyPair()]);
});

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

async function setUp(): Promise<{
  storage: MemoryObjectStorage;
  objects: FetchedObject[];
  workPath: string;
  folder: string;
  environment: Record<string, string>;
  lines: string[];
  run: (environment?: Record<string, string>) => Promise<number>;
}> {
  const storage = new MemoryObjectStorage();
  const objects = [
    await stored(storage, "chain-a", first, "backup-0", "the full backup"),
    await stored(storage, "chain-a", first, "segment-0", "log of chain a"),
    // The log after a change of chain, encrypted with the later chain's key.
    await stored(storage, "chain-b", second, "segment-1", "log of chain b"),
  ];
  const folder = await mkdtemp(join(tmpdir(), "pitrus-fetch-"));
  folders.push(folder);
  const workPath = join(folder, "work");
  const environment = {
    ...STORAGE_ENVIRONMENT,
    ...(await inputsOf(storage, objects, [{ name: "restore-segments", content: "segment-0\nsegment-1\n" }])),
    [RESTORE_FETCH_VARIABLES.chainKeys]: JSON.stringify({
      "chain-a": first.privateKey.reveal(),
      "chain-b": second.privateKey.reveal(),
    }),
    [RESTORE_FETCH_VARIABLES.workPath]: workPath,
  };
  const lines: string[] = [];
  return {
    storage,
    objects,
    workPath,
    folder,
    environment,
    lines,
    run: (given = environment) => restoreFetch(given, { storage, sink: (line) => lines.push(line) }),
  };
}

/** Whether a line of the log holds a secret of the trial. */
function leaks(lines: readonly string[]): boolean {
  const secrets = [
    first.privateKey.reveal(),
    second.privateKey.reveal(),
    STORAGE_ENVIRONMENT.PITRUS_S3_ACCESS_KEY,
    STORAGE_ENVIRONMENT.PITRUS_S3_SECRET_KEY,
  ];
  return lines.some((line) => secrets.some((secret) => line.includes(secret)));
}

describe("restore-fetch", () => {
  it("downloads, checks and decrypts each object into its file, with the key of its chain", async () => {
    const { workPath, lines, run } = await setUp();
    expect(await run()).toBe(0);
    expect((await readdir(workPath)).sort()).toEqual(["backup-0", "restore-segments", "segment-0", "segment-1"]);
    expect(await readFile(join(workPath, "restore-segments"), "utf8")).toBe("segment-0\nsegment-1\n");
    expect(await readFile(join(workPath, "backup-0"), "utf8")).toBe("the full backup");
    expect(await readFile(join(workPath, "segment-1"), "utf8")).toBe("log of chain b");
    expect(leaks(lines)).toBe(false);
  });

  it("downloads again only what an interrupted run left out, never a file half-written", async () => {
    const { storage, workPath, run } = await setUp();
    expect(await run()).toBe(0);
    await rm(join(workPath, "segment-1"));
    await writeFile(join(workPath, "segment-1.partial"), "half");
    storage.reads.clear();
    expect(await run()).toBe(0);
    expect([...storage.reads.keys()]).toEqual([INPUTS_KEY, "chains/chain-b/segment-1.age"]);
    expect(await readdir(workPath)).not.toContain("segment-1.partial");
    expect(await readFile(join(workPath, "segment-1"), "utf8")).toBe("log of chain b");
  });

  it("decrypts the objects of a segment uploaded in pieces end to end into one file (docs/adr/0060)", async () => {
    const { storage, objects, workPath, environment, run } = await setUp();
    const whole = await stored(storage, "chain-b", second, "segment-2", "first line\n");
    const pieces = [
      { ...(await stored(storage, "chain-b", second, "segment-2-a", "second line\n")), file: "segment-2" },
      { ...(await stored(storage, "chain-b", second, "segment-2-b", "")), file: "segment-2" },
      { ...(await stored(storage, "chain-b", second, "segment-2-c", "third line\n")), file: "segment-2" },
    ].map((object) => ({ ...object, append: true as const }));
    const variables = await inputsOf(storage, [...objects, whole, ...pieces], [], "restores/p7/inputs");
    expect(await run({ ...environment, ...variables })).toBe(0);
    expect(await readFile(join(workPath, "segment-2"), "utf8")).toBe("first line\nsecond line\nthird line\n");

    // Interrupted in the middle of the file: nothing under its name, and every object of it fetched again.
    await rm(join(workPath, "segment-2"));
    const last = pieces.at(-1);
    if (last === undefined) throw new Error("No piece.");
    const kept = await bytesOf((await storage.get(last.key))?.content ?? streamOf(new Uint8Array()));
    await storage.delete(last.key);
    expect(await run({ ...environment, ...variables })).toBe(1);
    expect(await readdir(workPath)).not.toContain("segment-2");
    expect(await readdir(workPath)).not.toContain("segment-2.partial");
    await storage.put(last.key, kept);
    storage.reads.clear();
    expect(await run({ ...environment, ...variables })).toBe(0);
    expect([...storage.reads.keys()].filter((key) => key.includes("segment-2"))).toHaveLength(4);
    expect(await readFile(join(workPath, "segment-2"), "utf8")).toBe("first line\nsecond line\nthird line\n");
  });

  it("refuses an object that follows no object of its file, or names a file twice apart", async () => {
    const { storage, objects, environment, lines, run } = await setUp();
    const [backup, segment] = objects;
    if (backup === undefined || segment === undefined) throw new Error("No object.");
    const cases: [string, readonly FetchedObject[]][] = [
      ["append follows no object of the same file", [{ ...segment, append: true }]],
      ["append follows no object of the same file", [backup, { ...segment, append: true }]],
      ["names the file of another object", [segment, backup, { ...segment, key: "other" }]],
    ];
    for (const [index, [problem, given]] of cases.entries()) {
      lines.length = 0;
      const variables = await inputsOf(storage, given, [], `restores/q${String(index)}/inputs`);
      expect(await run({ ...environment, ...variables })).toBe(2);
      expect(lines.join("\n")).toContain(problem);
    }
  });

  it("fails on an object modified in the bucket, and leaves no file of it", async () => {
    const { storage, objects, workPath, lines, run } = await setUp();
    const altered = objects[1];
    if (altered === undefined) throw new Error("No object.");
    // The same size, one byte changed in its middle.
    const bytes = new Uint8Array(
      await bytesOf((await storage.get(altered.key))?.content ?? streamOf(new Uint8Array())),
    );
    bytes[Math.floor(bytes.length / 2)] = (bytes[Math.floor(bytes.length / 2)] ?? 0) ^ 1;
    await storage.put(altered.key, bytes);
    expect(await run()).toBe(1);
    expect((await readdir(workPath)).sort()).toEqual(["backup-0", "restore-segments"]);
    expect(lines.join("\n")).toContain("did not verify");
    expect(leaks(lines)).toBe(false);
  });

  it("fails on an object of another size before it decrypts any of it, and on one missing", async () => {
    const { storage, objects, workPath, lines, run } = await setUp();
    const [, longer, missing] = objects;
    if (longer === undefined || missing === undefined) throw new Error("No object.");
    const kept = await bytesOf((await storage.get(longer.key))?.content ?? streamOf(new Uint8Array()));
    await storage.put(longer.key, new Uint8Array([...kept, 0]));
    expect(await run()).toBe(1);
    expect(lines.join("\n")).toContain("size-mismatch");
    expect((await readdir(workPath)).sort()).toEqual(["backup-0", "restore-segments"]);
    await storage.put(longer.key, kept);
    await storage.delete(missing.key);
    lines.length = 0;
    expect(await run()).toBe(1);
    expect(lines.join("\n")).toContain("missing-object");
    expect((await readdir(workPath)).sort()).toEqual(["backup-0", "restore-segments", "segment-0"]);
    expect(leaks(lines)).toBe(false);
  });

  it("refuses wrong settings by variable, without a value, before it reads the bucket", async () => {
    const { storage, environment, lines, run } = await setUp();
    const wrong = {
      ...environment,
      [RESTORE_FETCH_VARIABLES.inputsSize]: "-1",
      [RESTORE_FETCH_VARIABLES.inputsDigest]: "not-a-digest",
      [RESTORE_FETCH_VARIABLES.chainKeys]: JSON.stringify({ "chain-a": "AGE-SECRET-KEY-1-not-a-key-of-the-test" }),
      [RESTORE_FETCH_VARIABLES.workPath]: "relative/work",
      PITRUS_S3_SECRET_KEY: "",
    };
    storage.reads.clear();
    expect(await run(wrong)).toBe(2);
    expect(storage.reads.size).toBe(0);
    const text = lines.join("\n");
    for (const name of [
      RESTORE_FETCH_VARIABLES.inputsSize,
      RESTORE_FETCH_VARIABLES.inputsDigest,
      RESTORE_FETCH_VARIABLES.chainKeys,
      RESTORE_FETCH_VARIABLES.workPath,
      "PITRUS_S3_SECRET_KEY",
    ]) {
      expect(text).toContain(name);
    }
    expect(text).not.toContain("not-a-key-of-the-test");
    lines.length = 0;
    const { [RESTORE_FETCH_VARIABLES.inputsKey]: _key, ...withoutKey } = environment;
    expect(await run(withoutKey)).toBe(2);
    expect(lines.join("\n")).toContain(RESTORE_FETCH_VARIABLES.inputsKey);
  });

  it("refuses inputs that differ from those its job names, before it reads any object", async () => {
    const { storage, objects, workPath, lines, run } = await setUp();
    const written = (await bytesOf((await storage.get(INPUTS_KEY))?.content ?? streamOf(new Uint8Array()))).slice();
    // Someone who may write to the bucket points an object at a file outside the work volume, same size.
    const text = new TextDecoder().decode(written).replace('"file":"backup-0"', '"file":"../kup-0"');
    expect(text.length).toBe(written.length);
    await storage.put(INPUTS_KEY, new TextEncoder().encode(text));
    storage.reads.clear();
    expect(await run()).toBe(1);
    expect(lines.join("\n")).toContain("digest-mismatch");
    expect([...storage.reads.keys()]).toEqual([INPUTS_KEY]);
    await expect(readdir(workPath)).rejects.toThrow();
    // Longer, or missing: refused before a byte is read.
    await storage.put(INPUTS_KEY, new Uint8Array([...written, 32]));
    lines.length = 0;
    expect(await run()).toBe(1);
    expect(lines.join("\n")).toContain("size-mismatch");
    await storage.delete(INPUTS_KEY);
    lines.length = 0;
    expect(await run()).toBe(1);
    expect(lines.join("\n")).toContain("missing-object");
    expect(leaks(lines)).toBe(false);
    expect(objects.length).toBeGreaterThan(0);
  });

  it("refuses inputs it does not read, by what is wrong in them, without their values", async () => {
    const { storage, objects, environment, lines, run } = await setUp();
    const [backup] = objects;
    if (backup === undefined) throw new Error("No object.");
    const cases: [string, Record<string, string>][] = [
      [
        "file is not a file name",
        await inputsOf(storage, [{ ...backup, file: "../escape" }], [], "restores/p2/inputs"),
      ],
      [
        "names another file",
        await inputsOf(storage, objects, [{ name: "segment-0", content: "x" }], "restores/p3/inputs"),
      ],
      ["is not a file name", await inputsOf(storage, objects, [{ name: "a/b", content: "x" }], "restores/p4/inputs")],
    ];
    for (const [problem, variables] of cases) {
      lines.length = 0;
      expect(await run({ ...environment, ...variables })).toBe(2);
      expect(lines.join("\n")).toContain(problem);
      expect(lines.join("\n")).not.toContain("escape");
    }
    // A key missing for a chain an object is encrypted with.
    lines.length = 0;
    expect(await run({ ...environment, [RESTORE_FETCH_VARIABLES.chainKeys]: JSON.stringify({}) })).toBe(2);
    expect(lines.join("\n")).toContain("lacks the key");
    // Not inputs of a restore at all, whose digest the job carries all the same.
    const other = new TextEncoder().encode(JSON.stringify({ format: 2, type: "restore-inputs" }));
    await storage.put("restores/p5/inputs", other);
    lines.length = 0;
    const variables = {
      [RESTORE_FETCH_VARIABLES.inputsKey]: "restores/p5/inputs",
      [RESTORE_FETCH_VARIABLES.inputsSize]: String(other.length),
      [RESTORE_FETCH_VARIABLES.inputsDigest]: digestOf(other),
    };
    expect(await run({ ...environment, ...variables })).toBe(2);
    expect(lines.join("\n")).toContain("of a format the task reads");
  });

  it("removes what it wrote of an object that fails as it streams, past its first chunks", async () => {
    const { storage, objects, workPath, environment, run } = await setUp();
    // Three chunks of age's 64 KiB; the last one damaged, after two written.
    const large = await stored(storage, "chain-a", first, "backup-1", new Uint8Array(150 * 1024).fill(7));
    const bytes = new Uint8Array(await bytesOf((await storage.get(large.key))?.content ?? streamOf(new Uint8Array())));
    bytes[bytes.length - 20] = (bytes[bytes.length - 20] ?? 0) ^ 1;
    await storage.put(large.key, bytes);
    const variables = await inputsOf(storage, [...objects, large], [], "restores/p6/inputs");
    expect(await run({ ...environment, ...variables })).toBe(1);
    expect((await readdir(workPath)).sort()).toEqual(["backup-0", "segment-0", "segment-1"]);
  });

  it("masks the chain keys and the storage's keys in what it logs, even where an error quotes them", async () => {
    const { environment, objects, lines } = await setUp();
    class QuotingStorage extends MemoryObjectStorage {
      override get(): ReturnType<ObjectStorage["get"]> {
        return Promise.reject(
          new Error(
            `denied: ${first.privateKey.reveal()} ${second.privateKey.reveal()} ` +
              `${STORAGE_ENVIRONMENT.PITRUS_S3_ACCESS_KEY} ${STORAGE_ENVIRONMENT.PITRUS_S3_SECRET_KEY}`,
          ),
        );
      }
    }
    const quoting = new QuotingStorage();
    expect(await restoreFetch(environment, { storage: quoting, sink: (line) => lines.push(line) })).toBe(1);
    expect(lines.join("\n")).toContain("denied");
    expect(leaks(lines)).toBe(false);
    expect(objects.length).toBeGreaterThan(0);
  });

  it("fails with a key that does not open an object, without quoting it", async () => {
    const { environment, workPath, lines, run } = await setUp();
    const swapped = {
      ...environment,
      [RESTORE_FETCH_VARIABLES.chainKeys]: JSON.stringify({
        "chain-a": second.privateKey.reveal(),
        "chain-b": first.privateKey.reveal(),
      }),
    };
    expect(await run(swapped)).toBe(1);
    expect(await readdir(workPath)).toEqual(["restore-segments"]);
    expect(leaks(lines)).toBe(false);
  });
});

// The download of a restore against Garage (docs/adr/0040): the restore's inputs written to the bucket as the
// procedure writes them, the objects of a long chain read through the S3 adapter, and inputs changed in the bucket
// refused before any object is read. No database: the engine's part of a restore has its own tests.

import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ageStreamEncryption,
  digestOf,
  type FetchedObject,
  RESTORE_FETCH_VARIABLES,
  restoreInputsBytes,
  restoreInputsKey,
  Secret,
} from "@pitrus/core";
import { S3ObjectStorage } from "@pitrus/storage-s3";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { restoreFetch } from "../src/restore-fetch.js";

/** More objects than a job's definition could list on Dokploy, past which its deployment failed. */
const OBJECTS = 450;

describe("the download of a restore, against Garage", () => {
  const bucket = inject("pitrusTestBucket");
  const prefix = `run-${randomBytes(4).toString("hex")}/restore-fetch/`;
  const storage = new S3ObjectStorage({
    endpoint: bucket.endpoint,
    region: bucket.region,
    bucket: bucket.bucket,
    prefix,
    accessKey: Secret.of(bucket.accessKey),
    secretKey: Secret.of(bucket.secretKey),
    pathStyle: true,
  });
  const environment = {
    PITRUS_S3_ENDPOINT: bucket.endpoint,
    PITRUS_S3_REGION: bucket.region,
    PITRUS_S3_BUCKET: bucket.bucket,
    PITRUS_S3_PREFIX: prefix,
    PITRUS_S3_ACCESS_KEY: bucket.accessKey,
    PITRUS_S3_SECRET_KEY: bucket.secretKey,
  };
  const folders: string[] = [];
  let objects: FetchedObject[] = [];
  let chainKeys = "";

  beforeAll(async () => {
    const pair = await ageStreamEncryption.generateKeyPair();
    chainKeys = JSON.stringify({ "chain-1": pair.privateKey.reveal() });
    objects = await Promise.all(
      Array.from({ length: OBJECTS }, async (_, index) => {
        const plaintext = new Response(`segment ${String(index)}`).body;
        if (plaintext === null) throw new Error("No stream.");
        const ciphertext = new Uint8Array(
          await new Response(await ageStreamEncryption.encrypt(plaintext, [pair.publicKey])).arrayBuffer(),
        );
        const key = `agent-1/db-1/log/chain-1/${String(index).padStart(8, "0")}`;
        await storage.put(key, ciphertext);
        return {
          file: `segment-${String(index)}`,
          key,
          size: ciphertext.length,
          digest: digestOf(ciphertext),
          encryptedWith: "chain-1" as never,
        };
      }),
    );
  });

  afterAll(async () => {
    for await (const key of storage.list("")) await storage.delete(key).catch(() => undefined);
    await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
  });

  async function run(
    restore: string,
    inputs: Uint8Array,
    written = inputs,
  ): Promise<{ code: number; lines: string[]; work: string }> {
    const key = restoreInputsKey(restore);
    await storage.put(key, written);
    const folder = await mkdtemp(join(tmpdir(), "pitrus-test-fetch-"));
    folders.push(folder);
    const lines: string[] = [];
    const code = await restoreFetch(
      {
        ...environment,
        [RESTORE_FETCH_VARIABLES.inputsKey]: key,
        [RESTORE_FETCH_VARIABLES.inputsSize]: String(inputs.length),
        [RESTORE_FETCH_VARIABLES.inputsDigest]: digestOf(inputs),
        [RESTORE_FETCH_VARIABLES.chainKeys]: chainKeys,
        [RESTORE_FETCH_VARIABLES.workPath]: join(folder, "work"),
      },
      { sink: (line) => lines.push(line) },
    );
    return { code, lines, work: join(folder, "work") };
  }

  it("downloads every object its inputs list, and writes the engine's files beside them", async () => {
    const list = objects.map((object) => `${object.file}\n`).join("");
    const inputs = restoreInputsBytes({ objects, files: [{ name: "restore-segments", content: list }] });
    const { code, lines, work } = await run("p-whole", inputs);
    expect(code, lines.join("\n")).toBe(0);
    expect((await readdir(work)).length).toBe(OBJECTS + 1);
    expect(await readFile(join(work, `segment-${String(OBJECTS - 1)}`), "utf8")).toBe(`segment ${String(OBJECTS - 1)}`);
    expect(await readFile(join(work, "restore-segments"), "utf8")).toBe(list);
    expect(lines.join("\n")).not.toContain(bucket.secretKey);
  });

  it("refuses inputs changed in the bucket, before it reads an object", async () => {
    const inputs = restoreInputsBytes({ objects, files: [] });
    // Someone who may write to the bucket points an object outside the work volume, at the same size.
    const text = new TextDecoder().decode(inputs).replace('"file":"segment-0"', '"file":"../ment-0"');
    const { code, lines, work } = await run("p-changed", inputs, new TextEncoder().encode(text));
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("digest-mismatch");
    await expect(readdir(work)).rejects.toThrow();
  });
});

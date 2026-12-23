// The checks every S3-compatible storage passes, beyond the contract of the port: large objects in parts, an upload
// that fails leaving no part behind, and listings over several pages.

import { objectStorageContract } from "@pitrus/core/testing";
import { expect, it } from "vitest";

import { MIN_PART_BYTES, S3ObjectStorage, type S3StorageOptions } from "../src/index.js";
import { amzDate, authorization, canonicalQuery, EMPTY_PAYLOAD_HASH, uriEncode } from "../src/signature.js";

/** Where a suite runs: a storage's options, and the prefix of the run, which the suite leaves empty. */
export interface SuiteTarget {
  readonly options: () => S3StorageOptions;
}

function patterned(length: number, seed: number): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => (index * 13 + seed) & 0xff);
}

function chunked(bytes: Uint8Array, chunk: number): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(offset, offset + chunk));
      offset += chunk;
    },
  });
}

/** The keys of the multipart uploads in progress under a prefix of the bucket (ListMultipartUploads). */
async function uploadsInProgress(options: S3StorageOptions, prefix: string): Promise<string[]> {
  const endpoint = new URL(options.endpoint);
  const path = `/${options.bucket}`;
  const query: [string, string][] = [
    ["uploads", ""],
    ["prefix", prefix],
  ];
  const now = new Date();
  const headers = { host: endpoint.host, "x-amz-date": amzDate(now), "x-amz-content-sha256": EMPTY_PAYLOAD_HASH };
  const signature = authorization(
    { method: "GET", path, query, headers, payloadHash: EMPTY_PAYLOAD_HASH },
    { accessKey: options.accessKey, secretKey: options.secretKey },
    options.region,
    now,
  );
  const response = await fetch(`${endpoint.origin}${uriEncode(path, true)}?${canonicalQuery(query)}`, {
    headers: {
      "x-amz-date": headers["x-amz-date"],
      "x-amz-content-sha256": EMPTY_PAYLOAD_HASH,
      authorization: signature,
    },
  });
  expect(response.status).toBe(200);
  const text = await response.text();
  return [...text.matchAll(/<Upload>[\s\S]*?<Key>([^<]*)<\/Key>/gu)].map((match) => match[1] ?? "");
}

/** Registers the checks of the suite. */
export function storageSuite(target: SuiteTarget): void {
  for (const check of objectStorageContract) {
    it(`passes the contract: ${check.name}`, async () => {
      await check.run({ storage: new S3ObjectStorage(target.options()), prefix: "contract-run/" });
    });
  }

  it("stores a stream of several parts and gives it back whole", async () => {
    const storage = new S3ObjectStorage({ ...target.options(), partBytes: MIN_PART_BYTES });
    const bytes = patterned(2 * MIN_PART_BYTES + 4321, 9);
    await storage.put("parts/large", chunked(bytes, 256 * 1024), { expectedBytes: bytes.length });
    expect((await storage.stat("parts/large"))?.size).toBe(bytes.length);
    const object = await storage.get("parts/large");
    expect(object).toBeDefined();
    const read = new Uint8Array(await new Response(object?.content).arrayBuffer());
    expect(read.length).toBe(bytes.length);
    expect(Buffer.compare(read, bytes)).toBe(0);
  });

  it("leaves no part at the provider when the source of an upload fails", async () => {
    const options = { ...target.options(), partBytes: MIN_PART_BYTES };
    const storage = new S3ObjectStorage(options);
    let sent = 0;
    const failing = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 2 * MIN_PART_BYTES + 1) {
          controller.error(new Error("the source failed"));
          return;
        }
        controller.enqueue(new Uint8Array(1024 * 1024 + 1));
        sent += 1024 * 1024 + 1;
      },
    });
    await expect(storage.put("parts/failed", failing)).rejects.toThrow("the source failed");
    expect(await storage.stat("parts/failed")).toBeUndefined();
    expect(await uploadsInProgress(options, `${options.prefix ?? ""}parts/`)).toEqual([]);
  });

  it("lists over several pages, in the order of the keys' bytes", async () => {
    const storage = new S3ObjectStorage({ ...target.options(), listPageSize: 3 });
    const keys = ["paged/b", "paged/a-2", "paged/a%2F", "paged/a-10", "paged/c/d", "paged/A", "paged/_x"];
    for (const key of keys) await storage.put(key, new Uint8Array([1]));
    const listed: string[] = [];
    for await (const key of storage.list("paged/")) listed.push(key);
    expect(listed).toEqual([...keys].sort((a, b) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"))));
  });
}

/** Deletes every object under the storage's prefix. */
export async function emptyPrefix(options: S3StorageOptions): Promise<number> {
  const storage = new S3ObjectStorage(options);
  const keys: string[] = [];
  for await (const key of storage.list("")) keys.push(key);
  for (const key of keys) await storage.delete(key);
  return keys.length;
}

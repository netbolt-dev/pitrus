import { AccessDeniedError, Secret } from "@pitrus/core";
import { objectStorageContract } from "@pitrus/core/testing";
import { describe, expect, it } from "vitest";

import { FakeS3 } from "./fake-s3.test-support.js";
import { MIN_PART_BYTES, providerMessage, S3ObjectStorage, S3StorageError } from "./s3-object-storage.js";
import { authorization, EMPTY_PAYLOAD_HASH } from "./signature.js";
import { listPage } from "./xml.js";

function storageOn(fake: FakeS3, options: { prefix?: string; partBytes?: number; retries?: number } = {}) {
  return new S3ObjectStorage({
    endpoint: "http://storage.test:9000",
    region: fake.region,
    bucket: fake.bucket,
    accessKey: Secret.of(fake.accessKey),
    secretKey: Secret.of(fake.secretKey),
    fetch: fake.fetch,
    retries: options.retries ?? 0,
    ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
    ...(options.partBytes === undefined ? {} : { partBytes: options.partBytes }),
  });
}

// Objects of several MiB: built and compared byte by byte without a callback, so that they take milliseconds, not
// seconds, on a loaded machine.
function patterned(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index++) bytes[index] = (index * 7 + 3) & 0xff;
  return bytes;
}

/** Whether two byte arrays hold the same bytes. */
function sameBytes(actual: Uint8Array | undefined, expected: Uint8Array): boolean {
  return (
    actual !== undefined &&
    Buffer.from(actual.buffer, actual.byteOffset, actual.byteLength).equals(
      Buffer.from(expected.buffer, expected.byteOffset, expected.byteLength),
    )
  );
}

/** A stream of the bytes in chunks, that records whether it was cancelled. */
function trackedStream(bytes: Uint8Array, chunk: number) {
  const state = { cancelled: false, pulled: 0 };
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(offset, offset + chunk));
      offset += chunk;
      state.pulled = offset;
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

async function read(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

describe("SigV4", () => {
  it("signs the example of the S3 documentation as AWS does", () => {
    // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html, "GET Object": the published
    // example keys of AWS, which open nothing.
    const header = authorization(
      {
        method: "GET",
        path: "/test.txt",
        query: [],
        headers: {
          host: "examplebucket.s3.amazonaws.com",
          range: "bytes=0-9",
          "x-amz-content-sha256": EMPTY_PAYLOAD_HASH,
          "x-amz-date": "20130524T000000Z",
        },
        payloadHash: EMPTY_PAYLOAD_HASH,
      },
      {
        accessKey: Secret.of("AKIAIOSFODNN7EXAMPLE"),
        secretKey: Secret.of("wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"),
      },
      "us-east-1",
      new Date("2013-05-24T00:00:00Z"),
    );
    expect(header).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
        "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, " +
        "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });
});

describe("S3ObjectStorage", () => {
  for (const check of objectStorageContract) {
    it(`passes the contract: ${check.name}`, async () => {
      const fake = new FakeS3();
      fake.pageSize = 2;
      await check.run({ storage: storageOn(fake, { prefix: "installation/" }), prefix: "run/" });
    });
  }

  it("refuses a deletion its key may not make as the port's refusal of access, and any other as its own", async () => {
    const fake = new FakeS3();
    const storage = storageOn(fake, { retries: 0 });
    await storage.put("restores/p1/inputs", new Uint8Array([1]));
    fake.deletes = false;
    await expect(storage.delete("restores/p1/inputs")).rejects.toBeInstanceOf(AccessDeniedError);
    expect(fake.objects.size).toBe(1);
    fake.deletes = true;
    fake.failures.push({
      match: (method) => method === "DELETE",
      status: 403,
      code: "SignatureDoesNotMatch",
      times: 1,
    });
    const other = await storage.delete("restores/p1/inputs").catch((error: unknown) => error);
    expect(other).toBeInstanceOf(S3StorageError);
    expect(other).not.toBeInstanceOf(AccessDeniedError);
  });

  it("puts every key under the installation's prefix, and lists the keys without it", async () => {
    const fake = new FakeS3();
    const storage = storageOn(fake, { prefix: "pitrus/" });
    await storage.put("agent-1/state", new Uint8Array([1]));
    expect([...fake.objects.keys()]).toEqual(["pitrus/agent-1/state"]);
    const keys: string[] = [];
    for await (const key of storage.list("agent-1/")) keys.push(key);
    expect(keys).toEqual(["agent-1/state"]);
  });

  it("sends a stream larger than a part in parts of one size, holding the whole object at the end", async () => {
    const fake = new FakeS3();
    const storage = storageOn(fake, { partBytes: MIN_PART_BYTES });
    const bytes = patterned(2 * MIN_PART_BYTES + 12_345);
    await storage.put("big", trackedStream(bytes, 64 * 1024).stream);
    expect(fake.partSizes).toEqual([MIN_PART_BYTES, MIN_PART_BYTES, 12_345]);
    expect(fake.objects.get("big")?.length).toBe(bytes.length);
    expect(sameBytes(fake.objects.get("big"), bytes)).toBe(true);
    expect(fake.uploads.size).toBe(0);
  });

  it("sizes the parts so that 10 000 of them hold one and a half times the expected size", () => {
    const storage = storageOn(new FakeS3(), { partBytes: MIN_PART_BYTES });
    expect(storage.partSize()).toBe(MIN_PART_BYTES);
    expect(storage.partSize(1024 * 1024 * 1024)).toBe(MIN_PART_BYTES);
    expect(storage.partSize(1024 ** 4)).toBe(158 * 1024 * 1024);
  });

  it("aborts an upload whose part fails, leaves no part at the provider, and cancels the source", async () => {
    const fake = new FakeS3();
    fake.failures.push({
      match: (method, url) => method === "PUT" && url.searchParams.get("partNumber") === "2",
      status: 403,
      times: 1,
    });
    const storage = storageOn(fake, { partBytes: MIN_PART_BYTES });
    const { stream, state } = trackedStream(patterned(6 * MIN_PART_BYTES), 1024 * 1024);
    await expect(storage.put("failed", stream)).rejects.toBeInstanceOf(S3StorageError);
    expect(fake.uploads.size).toBe(0);
    expect(fake.objects.has("failed")).toBe(false);
    expect(fake.requests.some((request) => request.startsWith("DELETE /test-bucket/failed?uploadId="))).toBe(true);
    expect(state.cancelled).toBe(true);
    expect(state.pulled).toBeLessThan(6 * MIN_PART_BYTES);
  });

  it("aborts the upload when the source stream fails", async () => {
    const fake = new FakeS3();
    const storage = storageOn(fake, { partBytes: MIN_PART_BYTES });
    let sent = 0;
    const failing = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 2 * MIN_PART_BYTES) {
          controller.error(new Error("the backup tool stopped"));
          return;
        }
        controller.enqueue(new Uint8Array(1024 * 1024));
        sent += 1024 * 1024;
      },
    });
    await expect(storage.put("broken", failing)).rejects.toThrow("the backup tool stopped");
    expect(fake.uploads.size).toBe(0);
    expect(fake.objects.has("broken")).toBe(false);
  });

  it("sends again a request the storage failed for a moment", async () => {
    const fake = new FakeS3();
    fake.failures.push({ match: (method) => method === "PUT", status: 503, times: 2 });
    const storage = new S3ObjectStorage({
      endpoint: "http://storage.test:9000",
      region: fake.region,
      bucket: fake.bucket,
      accessKey: Secret.of(fake.accessKey),
      secretKey: Secret.of(fake.secretKey),
      fetch: fake.fetch,
      retries: 2,
    });
    await storage.put("retried", new Uint8Array([4, 2]));
    expect(fake.objects.get("retried")).toEqual(new Uint8Array([4, 2]));
  });

  it("names neither the keys of access nor a signature in its errors", async () => {
    const fake = new FakeS3();
    const storage = new S3ObjectStorage({
      endpoint: "http://storage.test:9000",
      region: fake.region,
      bucket: fake.bucket,
      accessKey: Secret.of("wrong-access-key-id"),
      secretKey: Secret.of("wrong-secret-key-value"),
      fetch: fake.fetch,
      retries: 0,
    });
    const error = await storage.get("agent-1/state").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(S3StorageError);
    const text = `${String(error)} ${JSON.stringify(error)}`;
    expect(text).toContain("HTTP 403 SignatureDoesNotMatch");
    expect(text).not.toContain("wrong-access-key-id");
    expect(text).not.toContain("wrong-secret-key-value");
    expect(text).not.toContain("Signature=");
  });

  it("keeps the provider's message apart from its own, for a log (docs/adr/0061)", async () => {
    const fake = new FakeS3();
    fake.failures.push({
      match: (method) => method === "PUT",
      status: 400,
      code: "BadRequest",
      message: "The number of versions of this object exceeds the limit (1000).",
      times: 1,
    });
    const error = await storageOn(fake)
      .put("agent-1/states/0000000083", new Uint8Array([1]))
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(S3StorageError);
    expect((error as S3StorageError).message).toBe(
      "The storage refused the writing of agent-1/states/0000000083: HTTP 400 BadRequest.",
    );
    expect((error as S3StorageError).providerMessage).toBe(
      "The number of versions of this object exceeds the limit (1000).",
    );
  });

  it("scrubs the provider's message of the key, of a signature and of what breaks a line, then cuts it", async () => {
    const fake = new FakeS3();
    fake.failures.push({
      match: (method) => method === "GET",
      status: 403,
      code: "AccessDenied",
      message: `Key ${fake.accessKey} with ${fake.secretKey} refused for /b/k?X-Amz-Credential=AKIA%2F1&amp;X-Amz-Signature=abc123&amp;x=1`,
      times: 1,
    });
    const error = (await storageOn(fake)
      .get("agent-1/agent")
      .catch((caught: unknown) => caught)) as S3StorageError;
    expect(error.providerMessage).toBe(
      "Key [secret] with [secret] refused for /b/k?X-Amz-Credential=[secret]&X-Amz-Signature=[secret]&x=1",
    );

    expect(providerMessage("<Error><Code>X</Code><Message>one&#10;two\tthree</Message></Error>", [])).toBe(
      "one two three",
    );
    expect(providerMessage("<Error><Code>X</Code><Message>Signature=zz AWSAccessKeyId=yy</Message></Error>", [])).toBe(
      "Signature=[secret] AWSAccessKeyId=[secret]",
    );
    const long = providerMessage(`<Error><Code>X</Code><Message>${"a".repeat(500)}</Message></Error>`, []);
    expect(long).toHaveLength(200);
    expect(long?.endsWith("…")).toBe(true);
    // A secret cut by the length would leak its beginning: the message is scrubbed before it is cut.
    const secret = "s".repeat(30);
    const cut = providerMessage(`<Error><Code>X</Code><Message>${"a".repeat(190)}${secret}</Message></Error>`, [
      secret,
    ]);
    expect(cut).toBe(`${"a".repeat(190)}[secret]`);
    expect(providerMessage("<Error><Code>X</Code></Error>", [])).toBeUndefined();
    expect(providerMessage("<Error><Code>X</Code><Message>  </Message></Error>", [])).toBeUndefined();
    expect(providerMessage("not an error", [])).toBeUndefined();
  });

  it("tags an object when asked, for lifecycle rules", async () => {
    const fake = new FakeS3();
    const storage = storageOn(fake);
    await storage.put("tagged", new Uint8Array([1]), { tags: { "pitrus-place": "segment" } });
    await storageOn(fake, { partBytes: MIN_PART_BYTES }).put("tagged-big", patterned(MIN_PART_BYTES + 1), {
      tags: { "pitrus-place": "backup" },
    });
    expect(fake.tags.get("tagged")).toBe("pitrus-place=segment");
    expect(fake.tags.get("tagged-big")).toBe("pitrus-place=backup");
  });

  it("gives an object as a stream with its size", async () => {
    const fake = new FakeS3();
    const storage = storageOn(fake);
    const bytes = patterned(1000);
    await storage.put("object", bytes);
    const object = await storage.get("object");
    expect(object?.size).toBe(1000);
    expect(await read(object?.content ?? new ReadableStream())).toEqual(bytes);
  });

  it("refuses an endpoint with a path or credentials, and a prefix that is not a folder", () => {
    const base = {
      region: "r",
      bucket: "bucket",
      accessKey: Secret.of("a"),
      secretKey: Secret.of("s"),
    };
    expect(() => new S3ObjectStorage({ ...base, endpoint: "https://s3.test/path" })).toThrow();
    expect(() => new S3ObjectStorage({ ...base, endpoint: "https://user:pass@s3.test" })).toThrow();
    expect(() => new S3ObjectStorage({ ...base, endpoint: "https://s3.test", prefix: "pitrus" })).toThrow();
    expect(() => new S3ObjectStorage({ ...base, endpoint: "ftp://s3.test" })).toThrow();
  });
});

describe("listPage", () => {
  it("decodes keys encoded as URLs, entities included", () => {
    const page = listPage(
      "<ListBucketResult><IsTruncated>true</IsTruncated>" +
        "<Contents><Key>a/b%25c</Key></Contents><Contents><Key>a/d&amp;e</Key></Contents>" +
        "<NextContinuationToken>tok&amp;en</NextContinuationToken></ListBucketResult>",
    );
    expect(page).toEqual({ keys: ["a/b%c", "a/d&e"], truncated: true, next: "tok&en" });
  });
});

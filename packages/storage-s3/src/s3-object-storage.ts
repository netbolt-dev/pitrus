// The object storage port for S3-compatible buckets (docs/adr/0018): a minimal client of the S3 REST API, signed with
// SigV4, over the fetch of Node.js. Each write carries the SHA-256 SigV4 signs and the MD5 of its body (Content-MD5),
// which a bucket with Object Lock requires; the repository checks its own digests too. Large
// objects go up in parts, read from their stream one part at a time; an upload that fails is aborted, so that no part
// waits at the provider. It never deletes a bucket nor changes its versioning, and no error names a key of access, a
// signature or a signed address: the message of the provider is kept apart, scrubbed (`providerMessage`).

import { createHash } from "node:crypto";
import { lookup } from "node:dns";

import {
  AccessDeniedError,
  type BucketRule,
  guardLookup,
  type ObjectStorage,
  OutboundAddressRefusedError,
  outboundAddressRefusal,
  type OutboundRule,
  type Secret,
  type StorageInspection,
  type StoredObject,
} from "@pitrus/core";
import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from "undici";

import {
  amzDate,
  authorization,
  canonicalQuery,
  type Credentials,
  EMPTY_PAYLOAD_HASH,
  sha256Hex,
  uriEncode,
} from "./signature.js";
import { readLifecycleRules, readObjectLockDays, readVersioning } from "./bucket-documents.js";
import { completeBody, errorCode, errorMessage, listPage, uploadId } from "./xml.js";

/**
 * The key the deletion check deletes, at the top of the installation's folder: no object is ever written there, and
 * no agent's folder bears its name, which starts with a dot. In a bucket that keeps versions, the deletion leaves a
 * delete marker, never listed, which the check then deletes when the key may.
 */
export const KEY_CHECK_KEY = ".pitrus-key-check";

// The parameters a request that writes or deletes may carry: those of an upload in parts, and the version of a
// delete marker the deletion check made. Anything else would set a setting of the bucket or of an object.
const WRITE_PARAMETERS = new Set(["uploads", "uploadId", "partNumber", "versionId"]);

/**
 * Pitrus never changes a bucket: no request but a reading on the bucket itself, and no request that writes a setting
 * of the bucket or of an object (docs/adr/0018, docs/adr/0035). Every request of the adapter goes through it.
 *
 * @throws If the request would delete the bucket, or set its versioning, its rules or any other setting.
 */
export function neverChangeTheBucket(method: string, key: string, query: readonly (readonly [string, string])[]): void {
  if (method === "GET" || method === "HEAD") return;
  if (key === "" || query.some(([name]) => !WRITE_PARAMETERS.has(name))) {
    throw new Error("Pitrus never changes the settings of a bucket nor deletes one.");
  }
}

const MIB = 1024 * 1024;
/** The smallest part S3 accepts, the last one excepted. */
export const MIN_PART_BYTES = 5 * MIB;
/** The largest number of parts of an upload. */
export const MAX_PARTS = 10_000;
/** The largest object one PUT stores. */
const MAX_SINGLE_PUT_BYTES = 5 * 1024 * MIB;

/** Where the objects of a repository are stored, and how to reach them. */
export interface S3StorageOptions {
  /** The address of the S3 service, such as `https://s3.example.com`: scheme, host and port only. */
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  /** The installation's folder in the bucket, under which every key goes: empty, or ending with `/`. */
  readonly prefix?: string;
  readonly accessKey: Secret;
  readonly secretKey: Secret;
  /**
   * Whether the bucket is in the path (`https://s3.example.com/bucket/key`), as most S3-compatible storages expect,
   * or in the host name (`https://bucket.s3.example.com/key`), as AWS prefers. Default: in the path.
   */
  readonly pathStyle?: boolean;
  /**
   * The size of the parts of an upload whose size is not announced: an object of up to 10 000 parts. Default 32 MiB,
   * so objects up to 312 GiB; an upload holds at most `partConcurrency + 1` parts in memory.
   */
  readonly partBytes?: number;
  /** How many parts of one upload are sent at a time. Default 2. */
  readonly partConcurrency?: number;
  /** How long a request waits for the headers of its answer, in milliseconds. Default 2 minutes. */
  readonly requestTimeoutMs?: number;
  /** How many times a request that failed for a reason that may pass is sent again. Default 4. */
  readonly retries?: number;
  /** How many keys a page of a listing holds at most; the storage's own limit by default (1 000 for S3). */
  readonly listPageSize?: number;
  /**
   * The rule of the outbound addresses (docs/adr/0028): when given, the endpoint, and every address its name resolves
   * to at each connection, must follow it, or the request fails without being sent again. The server gives it; the
   * agent does not, in v1.
   */
  readonly outboundRule?: OutboundRule;
  /** The fetch function; the global one by default, or undici's when an outbound rule is given. For tests. */
  readonly fetch?: typeof fetch;
  /** The clock that dates the signatures. For tests. */
  readonly now?: () => Date;
}

/** What a caller may say of an object it puts, beyond the port. */
export interface PutOptions {
  /**
   * The size the object is expected to reach, if the caller has an idea of it: the parts are sized so that 10 000 of
   * them hold one and a half times as much. Without it, the parts are of `partBytes`.
   */
  readonly expectedBytes?: number;
  /** Tags to set on the object (`x-amz-tagging`), which lifecycle rules can select objects by. */
  readonly tags?: Readonly<Record<string, string>>;
}

/**
 * A refusal or a failure of the storage, by operation and HTTP status. Its message names the key, nothing secret. The
 * provider's own message, scrubbed, is kept apart, for a log (`providerMessage`): never in the message, which the
 * interface may show.
 */
export class S3StorageError extends Error {
  constructor(
    readonly operation: string,
    readonly status: number | undefined,
    readonly code: string | undefined,
    key: string,
    detail?: string,
    readonly providerMessage?: string,
  ) {
    super(
      `The storage refused ${operation} of ${key === "" ? "the bucket's listing" : key}: ` +
        (status === undefined
          ? (detail ?? "no answer")
          : `HTTP ${String(status)}${code === undefined ? "" : ` ${code}`}`) +
        ".",
    );
    this.name = "S3StorageError";
  }
}

interface Call {
  readonly operation: string;
  readonly method: "GET" | "HEAD" | "PUT" | "POST" | "DELETE";
  /** The key relative to the bucket, prefix included; empty for the bucket itself. */
  readonly key: string;
  readonly query?: readonly (readonly [string, string])[];
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Uint8Array;
  /** Statuses that are answers, not failures. */
  readonly accept?: readonly number[];
}

/** The longest message of a provider kept, in characters. */
const MAX_PROVIDER_MESSAGE = 200;

// The parameters of a signature of S3, which a provider may quote from the request: their values are secrets.
const SIGNATURE_PARAMETERS =
  /\b(X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token|Signature|AWSAccessKeyId)=[^&\s"'<>]*/giu;

/**
 * The message of an error document, fit for a log: on one line, without control characters, the given secrets (the
 * identifier and the secret of the key) and the values of the signature parameters replaced, cut to 200 characters
 * once scrubbed. Undefined when the text holds no message.
 */
export function providerMessage(text: string, secrets: readonly string[]): string | undefined {
  const found = errorMessage(text);
  if (found === undefined) {
    return undefined;
  }
  // eslint-disable-next-line no-control-regex -- the control characters are what this removes.
  let message = found.replaceAll(/[\u0000-\u001f\u007f-\u009f]/gu, " ");
  for (const secret of secrets) {
    if (secret.length >= 4) {
      message = message.replaceAll(secret, "[secret]");
    }
  }
  message = message.replaceAll(SIGNATURE_PARAMETERS, "$1=[secret]").replaceAll(/\s+/gu, " ").trim();
  if (message.length > MAX_PROVIDER_MESSAGE) {
    message = `${message.slice(0, MAX_PROVIDER_MESSAGE - 1)}…`;
  }
  return message === "" ? undefined : message;
}

// Statuses after which the same request may succeed: the storage was busy or failed for a moment.
const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Reads a stream into parts of exactly `size` bytes, the last one shorter. */
async function* partsOf(reader: ReadableStreamDefaultReader<Uint8Array>, first: Uint8Array, size: number) {
  let buffer = new Uint8Array(size);
  let filled = 0;
  let pending: Uint8Array | undefined = first;
  for (;;) {
    let chunk = pending;
    pending = undefined;
    if (chunk === undefined) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      chunk = value;
    }
    while (chunk.length > 0) {
      const taken = Math.min(size - filled, chunk.length);
      buffer.set(chunk.subarray(0, taken), filled);
      filled += taken;
      chunk = chunk.subarray(taken);
      if (filled === size) {
        yield buffer;
        buffer = new Uint8Array(size);
        filled = 0;
      }
    }
  }
  if (filled > 0) {
    yield buffer.subarray(0, filled);
  }
}

/** Reads the start of a stream, up to `limit` bytes, and tells whether the stream ended within them. */
async function readHead(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  limit: number,
): Promise<{ readonly head: Uint8Array; readonly ended: boolean }> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return { head: concat(chunks, length), ended: true };
    }
    chunks.push(value);
    length += value.length;
    if (length > limit) {
      return { head: concat(chunks, length), ended: false };
    }
  }
}

function concat(chunks: readonly Uint8Array[], length: number): Uint8Array {
  if (chunks.length === 1 && chunks[0] !== undefined) {
    return chunks[0];
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function tagging(tags: Readonly<Record<string, string>> | undefined): Record<string, string> {
  if (tags === undefined || Object.keys(tags).length === 0) {
    return {};
  }
  return {
    "x-amz-tagging": Object.entries(tags)
      .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
      .join("&"),
  };
}

/** The object storage port over an S3-compatible bucket. */
export class S3ObjectStorage implements ObjectStorage {
  readonly #endpoint: URL;
  readonly #region: string;
  readonly #bucket: string;
  readonly #prefix: string;
  readonly #credentials: Credentials;
  readonly #pathStyle: boolean;
  readonly #partBytes: number;
  readonly #partConcurrency: number;
  readonly #timeoutMs: number;
  readonly #retries: number;
  readonly #listPageSize: number | undefined;
  readonly #fetch: typeof fetch;
  readonly #now: () => Date;

  /**
   * @throws If the endpoint is not an http or https address without a path, the prefix does not end with `/`, or
   *   the part size is outside what S3 accepts.
   */
  constructor(options: S3StorageOptions) {
    let endpoint: URL;
    try {
      endpoint = new URL(options.endpoint);
    } catch {
      throw new Error("The storage's endpoint is not an address.");
    }
    if (
      (endpoint.protocol !== "https:" && endpoint.protocol !== "http:") ||
      (endpoint.pathname !== "/" && endpoint.pathname !== "") ||
      endpoint.search !== "" ||
      endpoint.username !== "" ||
      endpoint.password !== ""
    ) {
      throw new Error("The storage's endpoint is an http or https address with a host and a port only.");
    }
    const prefix = options.prefix ?? "";
    if (prefix !== "" && (!prefix.endsWith("/") || prefix.startsWith("/"))) {
      throw new Error("The storage's prefix is empty, or a folder that ends with / and does not start with one.");
    }
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u.test(options.bucket)) {
      throw new Error("The bucket's name holds 3 to 63 lower-case letters, digits, dots and hyphens.");
    }
    if (options.region.length === 0) {
      throw new Error("The storage's region is not empty.");
    }
    const partBytes = options.partBytes ?? 32 * MIB;
    if (!Number.isSafeInteger(partBytes) || partBytes < MIN_PART_BYTES || partBytes > MAX_SINGLE_PUT_BYTES) {
      throw new Error("A part holds from 5 MiB to 5 GiB.");
    }
    this.#endpoint = endpoint;
    this.#region = options.region;
    this.#bucket = options.bucket;
    this.#prefix = prefix;
    this.#credentials = { accessKey: options.accessKey, secretKey: options.secretKey };
    this.#pathStyle = options.pathStyle ?? true;
    this.#partBytes = partBytes;
    this.#partConcurrency = Math.max(1, options.partConcurrency ?? 2);
    this.#timeoutMs = options.requestTimeoutMs ?? 120_000;
    this.#retries = options.retries ?? 4;
    this.#listPageSize = options.listPageSize;
    this.#fetch =
      options.fetch ?? (options.outboundRule === undefined ? fetch : guardedFetch(endpoint, options.outboundRule));
    this.#now = options.now ?? (() => new Date());
  }

  /** The size of the parts of an upload: uniform, as some storages require, and enough for its expected size. */
  partSize(expectedBytes?: number): number {
    if (expectedBytes === undefined || expectedBytes <= 0) {
      return this.#partBytes;
    }
    const needed = Math.ceil((expectedBytes * 1.5) / MAX_PARTS / MIB) * MIB;
    return Math.min(Math.max(this.#partBytes, needed), MAX_SINGLE_PUT_BYTES);
  }

  async put(key: string, content: Uint8Array | ReadableStream<Uint8Array>, options: PutOptions = {}): Promise<void> {
    const full = this.#key(key);
    const headers = tagging(options.tags);
    const size = this.partSize(options.expectedBytes);
    if (content instanceof Uint8Array) {
      if (content.length <= size) {
        await this.#putSingle(full, content, headers);
        return;
      }
      await this.#putParts(full, this.#bytesReader(content), new Uint8Array(0), size, headers);
      return;
    }
    const reader = content.getReader();
    try {
      const { head, ended } = await readHead(reader, size);
      if (ended) {
        await this.#putSingle(full, head, headers);
        return;
      }
      await this.#putParts(full, reader, head, size, headers);
    } catch (error) {
      // The source stops too: a backup tool that writes into it is not left running for nothing.
      await reader.cancel(error).catch(() => undefined);
      throw error;
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // A read still pending keeps the lock; the stream is cancelled anyway.
      }
    }
  }

  async get(key: string): Promise<StoredObject | undefined> {
    const response = await this.#send({ operation: "the reading", method: "GET", key: this.#key(key), accept: [404] });
    if (response.status === 404) {
      await response.body?.cancel();
      return undefined;
    }
    const size = Number(response.headers.get("content-length"));
    if (!Number.isSafeInteger(size) || size < 0 || response.body === null) {
      await response.body?.cancel();
      throw new S3StorageError("the reading", response.status, "NoLength", key);
    }
    return { size, content: response.body as ReadableStream<Uint8Array> };
  }

  async stat(key: string): Promise<{ readonly size: number } | undefined> {
    const response = await this.#send({ operation: "the size", method: "HEAD", key: this.#key(key), accept: [404] });
    await response.body?.cancel();
    if (response.status === 404) {
      return undefined;
    }
    const size = Number(response.headers.get("content-length"));
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new S3StorageError("the size", response.status, "NoLength", key);
    }
    return { size };
  }

  async *list(prefix: string): AsyncIterable<string> {
    let token: string | undefined;
    do {
      const query: [string, string][] = [
        ["list-type", "2"],
        ["prefix", this.#key(prefix)],
        ["encoding-type", "url"],
      ];
      if (this.#listPageSize !== undefined) {
        query.push(["max-keys", String(this.#listPageSize)]);
      }
      if (token !== undefined) {
        query.push(["continuation-token", token]);
      }
      const response = await this.#send({ operation: "the listing", method: "GET", key: "", query });
      const page = listPage(await response.text());
      for (const key of page.keys) {
        if (!key.startsWith(this.#prefix)) {
          throw new S3StorageError("the listing", response.status, "OutsidePrefix", prefix);
        }
        yield key.slice(this.#prefix.length);
      }
      token = page.truncated ? page.next : undefined;
      if (page.truncated && token === undefined) {
        throw new S3StorageError("the listing", response.status, "NoContinuationToken", prefix);
      }
    } while (token !== undefined);
  }

  async delete(key: string): Promise<void> {
    let response: Response;
    try {
      response = await this.#send({ operation: "the deletion", method: "DELETE", key: this.#key(key), accept: [404] });
    } catch (error) {
      // A key that may only write: the port's refusal, which a procedure may accept.
      if (error instanceof S3StorageError && error.status === 403 && error.code === "AccessDenied") {
        throw new AccessDeniedError(error.message);
      }
      throw error;
    }
    await response.body?.cancel();
  }

  /**
   * What the key may delete, found by deleting a key that holds no object (`KEY_CHECK_KEY`): refused, the key does not
   * delete; accepted, it does. In a bucket that keeps versions the deletion leaves a delete marker, which the check
   * deletes by its version: accepted, the key erases versions too; refused, what it deletes stays as a version. The
   * marker is then left, never listed. Each field is undefined when the answer does not tell. Only a refusal of access
   * (`AccessDenied`) says the key may not: another refusal, a clock too far off or a signature the storage does not
   * accept, fails the check, which then tells nothing.
   */
  async checkDeletion(): Promise<{ readonly deletes?: boolean; readonly erases?: boolean }> {
    const key = this.#key(KEY_CHECK_KEY);
    const response = await this.#send({
      operation: "the deletion check",
      method: "DELETE",
      key,
      accept: [403, 404, 405, 501],
    });
    if (response.status === 403) {
      await this.#accessDenied(response, "the deletion check", key);
      return { deletes: false, erases: false };
    }
    await response.body?.cancel();
    if (response.status === 405 || response.status === 501) return {};
    const marker = response.headers.get("x-amz-delete-marker") === "true";
    const version = response.headers.get("x-amz-version-id");
    if (!marker || version === null || version === "" || version === "null") return { deletes: true };
    const again = await this.#send({
      operation: "the deletion check",
      method: "DELETE",
      key,
      query: [["versionId", version]],
      accept: [403, 404, 405, 501],
    });
    if (again.status === 403) {
      await this.#accessDenied(again, "the deletion check", key);
      return { deletes: true, erases: false };
    }
    await again.body?.cancel();
    if (again.status === 405 || again.status === 501) return { deletes: true };
    return { deletes: true, erases: true };
  }

  /** Whether the bucket keeps versions; undefined when the key may not read it. */
  async versioning(): Promise<"enabled" | "suspended" | "off" | undefined> {
    const answer = await this.#bucketSetting("versioning", []);
    return answer === undefined ? undefined : answer === null ? "off" : readVersioning(answer);
  }

  /** The default retention of the bucket's object lock in days, null without one; undefined when it cannot be read. */
  async objectLockDays(): Promise<number | null | undefined> {
    const answer = await this.#bucketSetting("object-lock", ["ObjectLockConfigurationNotFoundError"]);
    return answer === undefined ? undefined : answer === null ? null : readObjectLockDays(answer);
  }

  /** The lifecycle rules of the bucket, empty without any; undefined when the key may not read them. */
  async lifecycleRules(): Promise<readonly BucketRule[] | undefined> {
    const answer = await this.#bucketSetting("lifecycle", ["NoSuchLifecycleConfiguration"]);
    return answer === undefined ? undefined : answer === null ? [] : readLifecycleRules(answer);
  }

  /**
   * What the key may do and how the bucket keeps objects (docs/adr/0035): the deletion check, then the bucket's
   * versioning, object lock and lifecycle rules, each read where the key may. A bucket that keeps no versions erases
   * what is deleted.
   */
  async inspect(now: Date): Promise<StorageInspection> {
    const deletion = await this.checkDeletion();
    const versioning = await this.versioning();
    const objectLockDays = await this.objectLockDays();
    const lifecycle = await this.lifecycleRules();
    const erases = deletion.erases ?? (deletion.deletes === true && versioning === "off" ? true : undefined);
    return {
      checkedAt: now,
      ...(deletion.deletes === undefined ? {} : { deletes: deletion.deletes }),
      ...(erases === undefined ? {} : { erases }),
      ...(versioning === undefined ? {} : { versioning }),
      ...(objectLockDays === undefined ? {} : { objectLockDays }),
      ...(lifecycle === undefined ? {} : { lifecycle }),
    };
  }

  // Reads a setting of the bucket: its document, null when the bucket has none (404, or the codes given), undefined
  // when the key may not read it (`AccessDenied`) or the storage does not answer this request. A bucket that does not
  // exist, or another refusal, fails the reading: it never reads as a bucket without the setting.
  async #bucketSetting(name: string, absent: readonly string[]): Promise<string | null | undefined> {
    const operation = `the reading of the bucket's ${name}`;
    const response = await this.#send({
      operation,
      method: "GET",
      key: "",
      query: [[name, ""]],
      accept: [400, 403, 404, 405, 501],
    });
    const body = await response.text().catch(() => "");
    if (response.ok) return body;
    const code = errorCode(body);
    if (code !== undefined && absent.includes(code)) return null;
    if (response.status === 404) {
      if (code === "NoSuchBucket") throw new S3StorageError(operation, 404, code, "");
      return null;
    }
    if (response.status === 403 && code !== "AccessDenied") throw new S3StorageError(operation, 403, code, "");
    return undefined;
  }

  // A refusal of access, the only 403 that tells what a key may do; any other fails the operation.
  async #accessDenied(response: Response, operation: string, key: string): Promise<void> {
    const code = errorCode(await response.text().catch(() => ""));
    if (code !== "AccessDenied") throw new S3StorageError(operation, 403, code, key);
  }

  #key(key: string): string {
    if (key.startsWith("/")) {
      throw new Error("A key of the repository does not start with /.");
    }
    return `${this.#prefix}${key}`;
  }

  #bytesReader(bytes: Uint8Array): ReadableStreamDefaultReader<Uint8Array> {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }).getReader();
  }

  async #putSingle(key: string, body: Uint8Array, headers: Record<string, string>): Promise<void> {
    const response = await this.#send({ operation: "the writing", method: "PUT", key, body, headers });
    await response.body?.cancel();
  }

  async #putParts(
    key: string,
    reader: ReadableStreamDefaultReader<Uint8Array>,
    head: Uint8Array,
    size: number,
    headers: Record<string, string>,
  ): Promise<void> {
    const created = await this.#send({
      operation: "the start of an upload",
      method: "POST",
      key,
      query: [["uploads", ""]],
      headers,
    });
    const id = uploadId(await created.text());
    if (id === undefined) {
      throw new S3StorageError("the start of an upload", created.status, "NoUploadId", key);
    }
    const etags: string[] = [];
    try {
      const running = new Set<Promise<void>>();
      let failure: Error | undefined;
      let number = 0;
      for await (const part of partsOf(reader, head, size)) {
        number += 1;
        if (number > MAX_PARTS) {
          throw new S3StorageError("the writing", undefined, undefined, key, "more than 10 000 parts");
        }
        const partNumber = number;
        const upload = this.#send({
          operation: "the writing of a part",
          method: "PUT",
          key,
          query: [
            ["partNumber", String(partNumber)],
            ["uploadId", id],
          ],
          body: part,
        }).then(
          async (response) => {
            await response.body?.cancel();
            const etag = response.headers.get("etag");
            if (etag === null) {
              throw new S3StorageError("the writing of a part", response.status, "NoETag", key);
            }
            etags[partNumber - 1] = etag;
          },
          (error: unknown) => {
            failure ??= error instanceof Error ? error : new Error("A part could not be written.");
          },
        );
        const tracked = upload.finally(() => running.delete(tracked));
        running.add(tracked);
        if (running.size >= this.#partConcurrency) {
          await Promise.race(running);
        }
        if (failure !== undefined) {
          throw failure;
        }
      }
      await Promise.all(running);
      if (failure !== undefined) {
        throw failure;
      }
      const body = new TextEncoder().encode(completeBody(etags));
      const completed = await this.#send({
        operation: "the end of an upload",
        method: "POST",
        key,
        query: [["uploadId", id]],
        headers: { "content-type": "application/xml" },
        body,
      });
      // S3 may answer 200 and fail in the body, once the parts are combined.
      const answer = await completed.text();
      const code = errorCode(answer);
      if (code !== undefined) {
        throw new S3StorageError(
          "the end of an upload",
          completed.status,
          code,
          key,
          undefined,
          this.#providerMessage(answer),
        );
      }
    } catch (error) {
      await this.#abort(key, id);
      throw error;
    }
  }

  async #abort(key: string, id: string): Promise<void> {
    try {
      const response = await this.#send({
        operation: "the abort of an upload",
        method: "DELETE",
        key,
        query: [["uploadId", id]],
        accept: [404],
      });
      await response.body?.cancel();
    } catch {
      // The upload stays at the provider until a lifecycle rule of incomplete uploads removes it; the caller sees
      // the error that made it abort.
    }
  }

  async #send(given: Call): Promise<Response> {
    neverChangeTheBucket(given.method, given.key, given.query ?? []);
    const body = given.body ?? new Uint8Array(0);
    const payloadHash = given.body === undefined ? EMPTY_PAYLOAD_HASH : sha256Hex(body);
    // A bucket with S3 Object Lock refuses a write without an MD5 or another checksum of its content (AWS, StorageGRID):
    // each write, an object or a part, carries the MD5 of its body, which every S3-compatible storage understands.
    const call: Call =
      given.method === "PUT" && given.body !== undefined
        ? { ...given, headers: { ...given.headers, "content-md5": createHash("md5").update(body).digest("base64") } }
        : given;
    let attempt = 0;
    for (;;) {
      attempt += 1;
      let response: Response;
      try {
        response = await this.#once(call, body, payloadHash);
      } catch (error) {
        if (refusalIn(error)) {
          throw new S3StorageError(call.operation, undefined, undefined, call.key, "an address Pitrus does not call");
        }
        if (attempt <= this.#retries) {
          await delay(200 * 2 ** (attempt - 1));
          continue;
        }
        const detail = error instanceof Error && error.name === "TimeoutError" ? "no answer in time" : "no answer";
        throw new S3StorageError(call.operation, undefined, undefined, call.key, detail);
      }
      if (response.ok || call.accept?.includes(response.status) === true) {
        return response;
      }
      const text = await response.text().catch(() => "");
      if (RETRYABLE.has(response.status) && attempt <= this.#retries) {
        await delay(200 * 2 ** (attempt - 1));
        continue;
      }
      throw new S3StorageError(
        call.operation,
        response.status,
        errorCode(text),
        call.key,
        undefined,
        this.#providerMessage(text),
      );
    }
  }

  #providerMessage(text: string): string | undefined {
    return providerMessage(text, [this.#credentials.accessKey.reveal(), this.#credentials.secretKey.reveal()]);
  }

  async #once(call: Call, body: Uint8Array, payloadHash: string): Promise<Response> {
    const host = this.#pathStyle ? this.#endpoint.host : `${this.#bucket}.${this.#endpoint.host}`;
    const path = this.#pathStyle
      ? `/${this.#bucket}${call.key === "" ? "" : `/${uriEncode(call.key, true)}`}`
      : `/${uriEncode(call.key, true)}`;
    const query = call.query ?? [];
    const now = this.#now();
    const headers: Record<string, string> = {
      host,
      "x-amz-date": amzDate(now),
      "x-amz-content-sha256": payloadHash,
      ...call.headers,
    };
    const signed = authorization(
      { method: call.method, path, query, headers, payloadHash },
      this.#credentials,
      this.#region,
      now,
    );
    const search = canonicalQuery(query);
    const url = `${this.#endpoint.protocol}//${host}${path}${search === "" ? "" : `?${search}`}`;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new DOMException("The storage did not answer in time.", "TimeoutError"));
    }, this.#timeoutMs);
    try {
      const sent: Record<string, string> = { ...headers, authorization: signed, "accept-encoding": "identity" };
      // fetch writes the host and the length itself, from the address and the body.
      delete sent.host;
      return await this.#fetch(url, {
        method: call.method,
        headers: sent,
        ...(call.body === undefined ? {} : { body }),
        // An answer that sends elsewhere is an error: an allowed address must not lead to a refused one.
        redirect: "manual",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * A fetch whose connections follow the rule of the outbound addresses: the endpoint as written, then each address its
 * name resolves to, through a guarded resolver (docs/adr/0028).
 *
 * @throws {OutboundAddressRefusedError} If the endpoint itself is a refused address.
 */
function guardedFetch(endpoint: URL, rule: OutboundRule): typeof fetch {
  const refusal = outboundAddressRefusal(endpoint, rule);
  if (refusal !== undefined) {
    throw new OutboundAddressRefusedError(refusal);
  }
  const scheme = endpoint.protocol === "http:" ? "http:" : "https:";
  const dispatcher = new Agent({ connect: { lookup: guardLookup(lookup, scheme, rule) } });
  return ((url: string | URL, init?: RequestInit) =>
    undiciFetch(url, { ...(init as unknown as UndiciRequestInit), dispatcher })) as unknown as typeof fetch;
}

/** Whether an error, or one of its causes, is a connection refused by the rule of the outbound addresses. */
function refusalIn(error: unknown): boolean {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth += 1) {
    if (current instanceof OutboundAddressRefusedError) {
      return true;
    }
  }
  return false;
}

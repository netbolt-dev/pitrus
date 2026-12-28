// An S3 server in memory, reached through a fetch function, for the unit tests of the adapter: the operations the
// adapter uses, path-style, with a check that each request is signed, and failures a test can inject.

import { createHash } from "node:crypto";

import { authorization } from "./signature.js";
import { Secret } from "@pitrus/core";

interface Upload {
  readonly key: string;
  readonly parts: Map<number, Uint8Array>;
}

/** What the fake records, and how a test makes it fail. */
export class FakeS3 {
  readonly objects = new Map<string, Uint8Array>();
  readonly uploads = new Map<string, Upload>();
  readonly tags = new Map<string, string>();
  /** Every request, as `METHOD path?query`. */
  readonly requests: string[] = [];
  /** The sizes of the parts written, in order. */
  readonly partSizes: number[] = [];
  /** How many keys a page of a listing holds. */
  pageSize = 1000;
  /** Whether the key may delete objects, and the versions a bucket that keeps them keeps of deleted ones. */
  deletes = true;
  erasesVersions = true;
  /** Whether the bucket keeps versions: a deletion then leaves a delete marker. */
  versioned = false;
  /** The documents of the bucket's settings, by the name of their request (`lifecycle`...); absent ones answer 404. */
  readonly settings = new Map<string, { readonly status: number; readonly body: string }>();
  /** The delete markers the deletions left, by key. */
  readonly markers = new Map<string, string>();
  /** Answers the next requests that match with this status instead of serving them. */
  failures: {
    readonly match: (method: string, url: URL) => boolean;
    readonly status: number;
    /** The error's code; `InternalError` by default. */
    readonly code?: string;
    /** The error's message, as XML, if it has one. */
    readonly message?: string;
    times: number;
  }[] = [];
  #nextUpload = 1;

  constructor(
    readonly bucket = "test-bucket",
    readonly accessKey = "test-access",
    readonly secretKey = "test-secret",
    readonly region = "test-region",
  ) {}

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    this.requests.push(`${method} ${url.pathname}${url.search}`);
    const headers = new Headers(init?.headers);
    const body = init?.body instanceof Uint8Array ? init.body : new Uint8Array(0);
    if (!this.#signed(method, url, headers)) {
      return new Response("<Error><Code>SignatureDoesNotMatch</Code></Error>", { status: 403 });
    }
    if (method === "PUT") {
      // As a bucket with Object Lock: a write without the MD5 of its body is refused, one with another MD5 too.
      const md5 = headers.get("content-md5");
      if (md5 === null) return new Response("<Error><Code>InvalidRequest</Code></Error>", { status: 400 });
      if (md5 !== createHash("md5").update(body).digest("base64")) {
        return new Response("<Error><Code>BadDigest</Code></Error>", { status: 400 });
      }
    }
    const failure = this.failures.find((candidate) => candidate.times > 0 && candidate.match(method, url));
    if (failure !== undefined) {
      failure.times -= 1;
      const message = failure.message === undefined ? "" : `<Message>${failure.message}</Message>`;
      return new Response(`<Error><Code>${failure.code ?? "InternalError"}</Code>${message}</Error>`, {
        status: failure.status,
      });
    }
    await Promise.resolve();
    const [, bucket, ...rest] = url.pathname.split("/");
    if (bucket !== this.bucket) {
      return new Response("<Error><Code>NoSuchBucket</Code></Error>", { status: 404 });
    }
    const key = decodeURIComponent(rest.join("/"));
    const query = url.searchParams;
    if (method === "GET" && key === "") {
      for (const name of ["versioning", "lifecycle", "object-lock"]) {
        if (!query.has(name)) continue;
        const setting = this.settings.get(name);
        return setting === undefined
          ? new Response("<Error><Code>NoSuchConfiguration</Code></Error>", { status: 404 })
          : new Response(setting.body, { status: setting.status });
      }
      return this.#list(query);
    }
    if (method === "POST" && query.has("uploads")) {
      const id = `upload-${String(this.#nextUpload++)}`;
      this.uploads.set(id, { key, parts: new Map() });
      const tagging = headers.get("x-amz-tagging");
      if (tagging !== null) this.tags.set(key, tagging);
      return new Response(`<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
    }
    const id = query.get("uploadId");
    if (id !== null) {
      const upload = this.uploads.get(id);
      if (upload === undefined) {
        return new Response("<Error><Code>NoSuchUpload</Code></Error>", { status: 404 });
      }
      if (method === "PUT") {
        const number = Number(query.get("partNumber"));
        upload.parts.set(number, Uint8Array.from(body));
        this.partSizes.push(body.length);
        return new Response(null, { headers: { etag: `"etag-${String(number)}"` } });
      }
      if (method === "DELETE") {
        this.uploads.delete(id);
        return new Response(null, { status: 204 });
      }
      if (method === "POST") {
        const numbers = [...new TextDecoder().decode(body).matchAll(/<PartNumber>(\d+)<\/PartNumber>/gu)].map((match) =>
          Number(match[1]),
        );
        const parts = numbers.map((number) => upload.parts.get(number) ?? new Uint8Array(0));
        const whole = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
        let offset = 0;
        for (const part of parts) {
          whole.set(part, offset);
          offset += part.length;
        }
        this.objects.set(upload.key, whole);
        this.uploads.delete(id);
        return new Response("<CompleteMultipartUploadResult></CompleteMultipartUploadResult>");
      }
    }
    switch (method) {
      case "PUT": {
        this.objects.set(key, Uint8Array.from(body));
        const tagging = headers.get("x-amz-tagging");
        if (tagging !== null) this.tags.set(key, tagging);
        return new Response(null);
      }
      case "GET":
      case "HEAD": {
        const object = this.objects.get(key);
        if (object === undefined) {
          return new Response(method === "GET" ? "<Error><Code>NoSuchKey</Code></Error>" : null, { status: 404 });
        }
        return new Response(method === "GET" ? object : null, {
          headers: { "content-length": String(object.length) },
        });
      }
      case "DELETE": {
        if (!this.deletes) return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
        const version = query.get("versionId");
        if (version !== null) {
          if (!this.erasesVersions) return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
          if (this.markers.get(key) === version) this.markers.delete(key);
          return new Response(null, { status: 204 });
        }
        this.objects.delete(key);
        if (!this.versioned) return new Response(null, { status: 204 });
        const marker = `marker-${String(this.markers.size + 1)}`;
        this.markers.set(key, marker);
        return new Response(null, {
          status: 204,
          headers: { "x-amz-delete-marker": "true", "x-amz-version-id": marker },
        });
      }
      default:
        return new Response(null, { status: 405 });
    }
  };

  #list(query: URLSearchParams): Response {
    const prefix = query.get("prefix") ?? "";
    const after = query.get("continuation-token") ?? "";
    const keys = [...this.objects.keys()].filter((key) => key.startsWith(prefix) && key > after).sort();
    const page = keys.slice(0, this.pageSize);
    const truncated = keys.length > page.length;
    const contents = page.map((key) => `<Contents><Key>${encodeURIComponent(key)}</Key></Contents>`).join("");
    const next = truncated ? `<NextContinuationToken>${page.at(-1) ?? ""}</NextContinuationToken>` : "";
    return new Response(
      `<ListBucketResult><IsTruncated>${String(truncated)}</IsTruncated>${contents}${next}</ListBucketResult>`,
    );
  }

  #signed(method: string, url: URL, headers: Headers): boolean {
    const given = headers.get("authorization") ?? "";
    const names = /SignedHeaders=([^,]+)/u.exec(given)?.[1]?.split(";") ?? [];
    const date = headers.get("x-amz-date") ?? "";
    const instant = new Date(
      `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${date.slice(9, 11)}:${date.slice(11, 13)}:${date.slice(13, 15)}Z`,
    );
    const signedHeaders = Object.fromEntries(
      names.map((name) => [name, name === "host" ? url.host : (headers.get(name) ?? "")]),
    );
    const expected = authorization(
      {
        method,
        path: url.pathname,
        query: [...url.searchParams.entries()],
        headers: signedHeaders,
        payloadHash: headers.get("x-amz-content-sha256") ?? "",
      },
      { accessKey: Secret.of(this.accessKey), secretKey: Secret.of(this.secretKey) },
      this.region,
      instant,
    );
    return given === expected;
  }
}

interface LifecycleJsonRule {
  readonly ID: string;
  readonly Status: string;
  readonly Filter:
    | { readonly Prefix: string }
    | { readonly And: { readonly Prefix: string; readonly Tags: { readonly Key: string; readonly Value: string }[] } };
  readonly Expiration?: { readonly Days: number };
  readonly NoncurrentVersionExpiration?: { readonly NoncurrentDays: number };
  readonly AbortIncompleteMultipartUpload?: { readonly DaysAfterInitiation: number };
}

/** What a person sends with the JSON of the lifecycle rules Pitrus shows, in the XML of the API. */
export function lifecycleXml(json: string): string {
  const { Rules } = JSON.parse(json) as { Rules: LifecycleJsonRule[] };
  const rule = (given: LifecycleJsonRule): string => {
    const filter =
      "And" in given.Filter
        ? `<And><Prefix>${given.Filter.And.Prefix}</Prefix>${given.Filter.And.Tags.map(
            (tag) => `<Tag><Key>${tag.Key}</Key><Value>${tag.Value}</Value></Tag>`,
          ).join("")}</And>`
        : `<Prefix>${given.Filter.Prefix}</Prefix>`;
    return [
      `<Rule><ID>${given.ID}</ID><Filter>${filter}</Filter><Status>${given.Status}</Status>`,
      given.Expiration ? `<Expiration><Days>${String(given.Expiration.Days)}</Days></Expiration>` : "",
      given.NoncurrentVersionExpiration
        ? `<NoncurrentVersionExpiration><NoncurrentDays>${String(given.NoncurrentVersionExpiration.NoncurrentDays)}</NoncurrentDays></NoncurrentVersionExpiration>`
        : "",
      given.AbortIncompleteMultipartUpload
        ? `<AbortIncompleteMultipartUpload><DaysAfterInitiation>${String(given.AbortIncompleteMultipartUpload.DaysAfterInitiation)}</DaysAfterInitiation></AbortIncompleteMultipartUpload>`
        : "",
      "</Rule>",
    ].join("");
  };
  return `<LifecycleConfiguration>${Rules.map(rule).join("")}</LifecycleConfiguration>`;
}

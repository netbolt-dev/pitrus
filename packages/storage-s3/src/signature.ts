// AWS Signature Version 4 for S3 (https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html):
// the Authorization header of a request, computed from its method, path, query, headers and the SHA-256 of its body.
// The secret key enters the HMAC only: nothing here returns or prints it.

import { createHash, createHmac } from "node:crypto";

import type { Secret } from "@pitrus/core";

/** The SHA-256 of an empty body, which GET, HEAD and DELETE requests sign. */
export const EMPTY_PAYLOAD_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/** The hexadecimal SHA-256 of bytes. */
export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function hmac(key: Uint8Array | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

/**
 * Encodes a text as SigV4 encodes URI components: every byte but the unreserved characters of RFC 3986
 * (`A-Z a-z 0-9 - . _ ~`) as `%XX` in upper case; `/` too, unless `keepSlash`.
 */
export function uriEncode(text: string, keepSlash = false): string {
  const encoded = encodeURIComponent(text).replace(
    /[!'()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return keepSlash ? encoded.replaceAll("%2F", "/") : encoded;
}

/** The access key pair of a bucket. */
export interface Credentials {
  readonly accessKey: Secret;
  readonly secretKey: Secret;
}

/** A request to sign. */
export interface SignedRequest {
  readonly method: string;
  /** The path, already encoded as it is sent. */
  readonly path: string;
  /** The query parameters, not encoded. */
  readonly query: readonly (readonly [string, string])[];
  /** The headers to sign, by lower-case name; `host` included. */
  readonly headers: Readonly<Record<string, string>>;
  /** The hexadecimal SHA-256 of the body. */
  readonly payloadHash: string;
}

/** The time of a request as SigV4 writes it: `20130524T000000Z`. */
export function amzDate(date: Date): string {
  return date
    .toISOString()
    .replaceAll(/[-:]/gu, "")
    .replace(/\.\d{3}/u, "");
}

/** The query string of a request, sorted and encoded as SigV4 signs it, and as it is sent. */
export function canonicalQuery(query: readonly (readonly [string, string])[]): string {
  return query
    .map(([name, value]) => [uriEncode(name), uriEncode(value)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
}

/**
 * The Authorization header of a request. The request's headers must hold `x-amz-date`, with the same instant as
 * `date`, and `x-amz-content-sha256`.
 */
export function authorization(
  request: SignedRequest,
  credentials: Credentials,
  region: string,
  date: Date,
  service = "s3",
): string {
  const names = Object.keys(request.headers)
    .map((name) => name.toLowerCase())
    .sort();
  const headers = new Map(Object.entries(request.headers).map(([name, value]) => [name.toLowerCase(), value]));
  const canonicalHeaders = names
    .map((name) => `${name}:${(headers.get(name) ?? "").trim().replaceAll(/\s+/gu, " ")}\n`)
    .join("");
  const signedHeaders = names.join(";");
  const canonicalRequest = [
    request.method,
    request.path,
    canonicalQuery(request.query),
    canonicalHeaders,
    signedHeaders,
    request.payloadHash,
  ].join("\n");
  const day = amzDate(date).slice(0, 8);
  const scope = `${day}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate(date), scope, sha256Hex(canonicalRequest)].join("\n");
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${credentials.secretKey.reveal()}`, day), region), service),
    "aws4_request",
  );
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  return (
    `AWS4-HMAC-SHA256 Credential=${credentials.accessKey.reveal()}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`
  );
}

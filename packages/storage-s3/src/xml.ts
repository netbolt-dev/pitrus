// The few XML documents of the S3 API the adapter reads and writes: a page of ListObjectsV2, the identifier of a
// multipart upload, the error code and message of a refusal, and the body that completes an upload. Read with patterns: S3 writes
// them flat, and the adapter reads nothing else from them.

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Decodes the five named entities of XML and its numeric references. */
export function decodeXml(text: string): string {
  return text.replaceAll(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/gu, (whole, entity: string) => {
    if (entity.startsWith("#x")) {
      return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    }
    if (entity.startsWith("#")) {
      return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    }
    return ENTITIES[entity] ?? whole;
  });
}

function escapeXml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function firstElement(xml: string, name: string): string | undefined {
  const match = new RegExp(`<${name}>([^<]*)</${name}>`, "u").exec(xml);
  return match?.[1] === undefined ? undefined : decodeXml(match[1]);
}

/** A page of a listing. */
export interface ListPage {
  /** The keys of the page, in the order the storage gives them. */
  readonly keys: readonly string[];
  readonly truncated: boolean;
  /** The token of the next page, when the listing is truncated. */
  readonly next?: string;
}

/**
 * Reads a page of ListObjectsV2 asked with `encoding-type=url`: each key is URL-encoded, so that no character of a
 * key, a control character included, is lost in the XML.
 */
export function listPage(xml: string): ListPage {
  const keys: string[] = [];
  for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/gu)) {
    const key = firstElement(match[1] ?? "", "Key");
    if (key !== undefined) {
      keys.push(decodeURIComponent(key.replaceAll("+", " ")));
    }
  }
  const truncated = firstElement(xml, "IsTruncated") === "true";
  const next = firstElement(xml, "NextContinuationToken");
  return { keys, truncated, ...(next === undefined ? {} : { next }) };
}

/** The identifier of a multipart upload, from the answer that started it. */
export function uploadId(xml: string): string | undefined {
  return firstElement(xml, "UploadId");
}

/** The code of an error document (`NoSuchKey`, `AccessDenied`...), if the text is one. */
export function errorCode(xml: string): string | undefined {
  if (!xml.includes("<Error>")) {
    return undefined;
  }
  const code = firstElement(xml, "Code");
  // A code is a word: anything else from the body is not repeated in a message.
  return code !== undefined && /^[A-Za-z0-9.]{1,64}$/u.test(code) ? code : "Error";
}

/**
 * The message of an error document, which the provider writes for a person, if the text is one and holds one. It may
 * quote the request: the adapter scrubs it before it keeps it (`providerMessage`).
 */
export function errorMessage(xml: string): string | undefined {
  if (!xml.includes("<Error>")) {
    return undefined;
  }
  return firstElement(xml, "Message");
}

/** The body that completes a multipart upload, with the ETag of each part in order. */
export function completeBody(etags: readonly string[]): string {
  const parts = etags
    .map((etag, index) => `<Part><PartNumber>${String(index + 1)}</PartNumber><ETag>${escapeXml(etag)}</ETag></Part>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload>${parts}</CompleteMultipartUpload>`;
}

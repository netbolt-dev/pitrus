// What the tools print of a failure: the error of a test, with the page Playwright joins to it, may name the test
// Dokploy's address, the bucket's endpoint, the bucket and the key's identifier, which stay out of every log. They
// are replaced by a word that says what they were, the secrets too, before the reporter prints the failure.
import type { TestAccess } from "./access.js";

/** A value of the test access, and the word printed in its place. */
export interface Mask {
  readonly value: string;
  readonly label: string;
}

/** The values of the test access that a failure may show, longest first, so that a URL goes before its host. */
export function accessMasks(access: TestAccess): Mask[] {
  const masks: Mask[] = [
    { value: access.url, label: "[dokploy-url]" },
    { value: new URL(access.url).host, label: "[dokploy-host]" },
    { value: new URL(access.url).hostname, label: "[dokploy-host]" },
    { value: access.owner.reveal(), label: "[owner-key]" },
    { value: access.member.reveal(), label: "[member-key]" },
  ];
  if (access.bucket !== undefined) {
    const endpoint = new URL(access.bucket.endpoint);
    masks.push(
      { value: access.bucket.endpoint, label: "[s3-endpoint]" },
      { value: endpoint.host, label: "[s3-host]" },
      { value: access.bucket.bucket, label: "[bucket]" },
      { value: access.bucket.accessKey.reveal(), label: "[access-key-id]" },
      { value: access.bucket.secretKey.reveal(), label: "[secret-access-key]" },
    );
  }
  return masks.filter((mask) => mask.value.length >= 4).sort((a, b) => b.value.length - a.value.length);
}

/** A text with every masked value replaced. */
export function maskText(text: string, masks: readonly Mask[]): string {
  return masks.reduce((masked, mask) => masked.split(mask.value).join(mask.label), text);
}

/**
 * Masks every text of a value in place, through its arrays and objects: an error as the runner serialized it, with
 * its message, its stack and the page joined to it, which are texts.
 */
export function maskDeep(value: unknown, masks: readonly Mask[], seen = new WeakSet<object>()): unknown {
  if (typeof value === "string") return maskText(value, masks);
  if (typeof value !== "object" || value === null || seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) value[index] = maskDeep(value[index], masks, seen);
    return value;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const masked = maskDeep(record[key], masks, seen);
    try {
      record[key] = masked;
    } catch {
      // A property that cannot be written keeps its value: the runner's own objects are plain, and never so.
    }
  }
  return value;
}

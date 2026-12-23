// The documents of a bucket's own settings that the adapter reads, never writes (docs/adr/0035): its versioning, its
// default object lock and its lifecycle rules, read back in the neutral terms of the core. And the documents Pitrus
// shows the person to set them, and the rights of its keys, at the provider: the adapter itself never sends them.

import type { BucketRule } from "@pitrus/core";

import { decodeXml } from "./xml.js";

function elements(xml: string, name: string): string[] {
  return [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "gu"))].map((match) => match[1] ?? "");
}

function text(xml: string, name: string): string | undefined {
  const match = new RegExp(`<${name}>([^<]*)</${name}>`, "u").exec(xml);
  return match?.[1] === undefined ? undefined : decodeXml(match[1]);
}

function has(xml: string, name: string): boolean {
  return new RegExp(`<${name}[\\s>/]`, "u").test(xml);
}

function days(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d{1,6}$/u.test(value.trim())) return undefined;
  return Number(value.trim());
}

/** Whether the bucket keeps versions, from the answer of GetBucketVersioning: never set is `off`. */
export function readVersioning(xml: string): "enabled" | "suspended" | "off" {
  const status = text(xml, "Status");
  return status === "Enabled" ? "enabled" : status === "Suspended" ? "suspended" : "off";
}

/**
 * The default retention of the bucket's object lock, in days, from the answer of GetObjectLockConfiguration; null when
 * the lock is not enabled or sets no default retention.
 */
export function readObjectLockDays(xml: string): number | null {
  if (text(xml, "ObjectLockEnabled") !== "Enabled") return null;
  const retention = elements(xml, "DefaultRetention")[0];
  if (retention === undefined) return null;
  const inDays = days(text(retention, "Days"));
  if (inDays !== undefined) return inDays;
  const years = days(text(retention, "Years"));
  return years === undefined ? null : years * 365;
}

// What of a rule Pitrus does not read: it reports the rule rather than guess what it does.
const UNREAD = ["ObjectSizeGreaterThan", "ObjectSizeLessThan", "Transition", "NoncurrentVersionTransition"];

/** The lifecycle rules of the bucket, from the answer of GetBucketLifecycleConfiguration. */
export function readLifecycleRules(xml: string): readonly BucketRule[] {
  return elements(xml, "Rule").map((rule, position) => {
    const filter = elements(rule, "Filter")[0];
    const scope = filter === undefined ? rule : (elements(filter, "And")[0] ?? filter);
    const tags: Record<string, string> = {};
    for (const tag of elements(scope, "Tag")) {
      const key = text(tag, "Key");
      if (key !== undefined) tags[key] = text(tag, "Value") ?? "";
    }
    const expiration = elements(rule, "Expiration")[0];
    const noncurrent = elements(rule, "NoncurrentVersionExpiration")[0];
    const expireAfterDays = expiration === undefined ? undefined : days(text(expiration, "Days"));
    const expireNoncurrentAfterDays = noncurrent === undefined ? undefined : days(text(noncurrent, "NoncurrentDays"));
    const incomplete = elements(rule, "AbortIncompleteMultipartUpload")[0];
    const abortIncompleteAfterDays =
      incomplete === undefined ? undefined : days(text(incomplete, "DaysAfterInitiation"));
    const unread =
      UNREAD.some((name) => has(rule, name)) ||
      (expiration !== undefined && has(expiration, "Date")) ||
      (expiration !== undefined && expireAfterDays === undefined && !has(expiration, "ExpiredObjectDeleteMarker"));
    return {
      id: text(rule, "ID") ?? `rule-${String(position + 1)}`,
      enabled: text(rule, "Status") === "Enabled",
      prefix: text(scope, "Prefix") ?? text(rule, "Prefix") ?? "",
      tags,
      ...(expireAfterDays === undefined ? {} : { expireAfterDays }),
      ...(expireNoncurrentAfterDays === undefined ? {} : { expireNoncurrentAfterDays }),
      ...(abortIncompleteAfterDays === undefined ? {} : { abortIncompleteAfterDays }),
      ...(unread ? { unread: true } : {}),
    };
  });
}

/**
 * The lifecycle configuration to set, as the JSON that `aws s3api put-bucket-lifecycle-configuration` and most
 * consoles of S3-compatible storages take. Pitrus shows it; the person sets it with a key that may.
 */
export function lifecycleConfiguration(rules: readonly BucketRule[]): string {
  return JSON.stringify(
    {
      Rules: rules.map((rule) => ({
        ID: rule.id,
        Status: rule.enabled ? "Enabled" : "Disabled",
        // A filter by a prefix alone, without tags, is written without And, which wants two conditions.
        Filter:
          Object.keys(rule.tags).length === 0
            ? { Prefix: rule.prefix }
            : { And: { Prefix: rule.prefix, Tags: Object.entries(rule.tags).map(([Key, Value]) => ({ Key, Value })) } },
        ...(rule.expireAfterDays === undefined ? {} : { Expiration: { Days: rule.expireAfterDays } }),
        ...(rule.expireNoncurrentAfterDays === undefined
          ? {}
          : { NoncurrentVersionExpiration: { NoncurrentDays: rule.expireNoncurrentAfterDays } }),
        ...(rule.abortIncompleteAfterDays === undefined
          ? {}
          : { AbortIncompleteMultipartUpload: { DaysAfterInitiation: rule.abortIncompleteAfterDays } }),
      })),
    },
    null,
    2,
  );
}

/** Who a key is for: the interface, for the whole installation, or one agent, for its own folder. */
export type KeyHolder = { readonly kind: "interface" } | { readonly kind: "agent"; readonly agent: string };

/** What a policy of access takes. */
export interface AccessPolicyInput {
  readonly bucket: string;
  /** The installation's folder in the bucket: empty, or ending with `/`. */
  readonly prefix: string;
  readonly holder: KeyHolder;
  /** Whether the key may delete: only when Pitrus deletes old backups. */
  readonly deletes: boolean;
  /** Whether the key tags what it writes with its place, for lifecycle rules. */
  readonly tags: boolean;
}

/**
 * The rights a key needs, as an access policy in the language of AWS IAM, which several S3-compatible storages take
 * as such or as a bucket policy: to list, read and write its folder, to tag what it writes when lifecycle rules
 * select objects by tag, and to delete only when Pitrus deletes. Without deletion, the policy denies it outright, so
 * that a broader grant elsewhere does not give it back. The interface's key may also read the bucket's settings,
 * which it checks. Pitrus shows it; the person creates the key at the provider.
 */
export function accessPolicy(input: AccessPolicyInput): string {
  const folder = input.holder.kind === "agent" ? `${input.prefix}${input.holder.agent}/` : input.prefix;
  const bucket = `arn:aws:s3:::${input.bucket}`;
  const objects = `${bucket}/${folder}*`;
  const write = ["s3:PutObject", ...(input.tags ? ["s3:PutObjectTagging"] : [])];
  const remove = ["s3:DeleteObject", "s3:DeleteObjectVersion"];
  const statements: Record<string, unknown>[] = [
    {
      Sid: "List",
      Effect: "Allow",
      Action: ["s3:ListBucket"],
      Resource: [bucket],
      Condition: { StringLike: { "s3:prefix": [`${folder}*`] } },
    },
    {
      Sid: "ReadWrite",
      Effect: "Allow",
      Action: [
        "s3:GetObject",
        ...write,
        "s3:AbortMultipartUpload",
        "s3:ListMultipartUploadParts",
        ...(input.deletes ? remove : []),
      ],
      Resource: [objects],
    },
  ];
  if (input.holder.kind === "interface") {
    statements.push({
      Sid: "ReadBucketSettings",
      Effect: "Allow",
      Action: ["s3:GetBucketVersioning", "s3:GetBucketObjectLockConfiguration", "s3:GetLifecycleConfiguration"],
      Resource: [bucket],
    });
  }
  if (!input.deletes) {
    statements.push({
      Sid: "NeverDelete",
      Effect: "Deny",
      Action: [...remove, "s3:BypassGovernanceRetention"],
      Resource: [`${bucket}/*`],
    });
  }
  statements.push({
    Sid: "NeverChangeTheBucket",
    Effect: "Deny",
    Action: [
      "s3:DeleteBucket",
      "s3:PutBucketVersioning",
      "s3:PutLifecycleConfiguration",
      "s3:PutBucketPolicy",
      "s3:DeleteBucketPolicy",
      "s3:PutBucketObjectLockConfiguration",
    ],
    Resource: [bucket],
  });
  return JSON.stringify({ Version: "2012-10-17", Statement: statements }, null, 2);
}

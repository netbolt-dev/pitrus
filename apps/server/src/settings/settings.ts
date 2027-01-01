// The settings of an installation, as the tool data keeps them and as the API takes them (architecture, section 6).
// Secrets among them (the storage secret key, the address of the alert channel) are write-only: the API says
// whether one is set, never what it is, and the audit log records only closed values.
import type { Secret } from "@pitrus/core";
import { z } from "zod";

import { keyOpening } from "../keys/key-opening.js";
import { sealedSecretsByAccount } from "../keys/sealed-forms.js";
import { browserKey } from "../security/browser-proof.js";

/** The platform Pitrus drives, named on the screens of the platform access only. Dokploy in v1. */
export const PLATFORM_NAME = "Dokploy";

/**
 * The panel's address inside the platform's network, for an interface on the panel's own server: the rule of the
 * outbound addresses allows it over http, since its name resolves to a private address (docs/adr/0028).
 */
export const PLATFORM_INTERNAL_PANEL_ADDRESS = "http://dokploy:3000";

/** An address of a web service: http or https, with no user, password, query or fragment, which would be secrets. */
const serviceAddress = z
  .string()
  .trim()
  .max(2048)
  .refine((text) => {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return false;
    }
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === ""
    );
  });

/** A key or token pasted by a person: printable ASCII, no spaces. */
export const pastedKey = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .regex(/^[\x21-\x7e]+$/u);

export const PLATFORM_ACCESS_MODES = ["sealed", "disposable", "manual"] as const;

/**
 * How Pitrus reaches the platform for the procedures (architecture, section 6): with a sealed key, unlocked for the
 * time of a procedure; with a disposable key pasted for each one; or by hand, with no key.
 */
export const platformAccess = z.strictObject({
  mode: z.enum(PLATFORM_ACCESS_MODES),
  /** The address of the platform's panel, which the API is reached through. Required but by hand. */
  panelUrl: serviceAddress.nullable(),
});
export type PlatformAccess = z.infer<typeof platformAccess>;

/**
 * A platform API key handed over for a procedure, or to try it before its copies are kept. Never an age private key: if
 * a sealed copy were swapped for the master key's, the browser would hand the master key to the server (docs/adr/0011).
 */
export const platformApiKey = pastedKey.refine((key) => !/^AGE-SECRET-KEY-/iu.test(key));

/** The platform key sealed by the browser, with the key itself, tried once and never kept (docs/adr/0057). */
export const sealedPlatformKey = z.strictObject({ copies: sealedSecretsByAccount, key: platformApiKey });
export type SealedPlatformKey = z.infer<typeof sealedPlatformKey>;

/**
 * The platform access as the API takes it. `sealed`: the platform key the browser sealed for this very address, a new
 * one or the one it keeps; without it, a new address forgets the key (docs/adr/0054).
 */
export const platformAccessChange = platformAccess.extend({ sealed: sealedPlatformKey.optional() });

export const RETENTION_MODES = ["lifecycle_rules", "pitrus_deletes", "keep_everything"] as const;
export type RetentionMode = (typeof RETENTION_MODES)[number];

// A bucket name of S3 (lower case, digits, dots and hyphens, 3 to 63 characters); an installation prefix made of the
// characters of the repository's identifiers, in segments separated by slashes.
const bucket = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u);
const segment = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
const installationPrefix = z
  .string()
  .trim()
  .max(200)
  .regex(new RegExp(`^${segment}(?:/${segment})*$`, "u"));

/** The storage as the API takes it: the secret key may be left out to keep the one set. */
export const storageInput = z.strictObject({
  endpoint: serviceAddress,
  region: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9-]+$/u),
  bucket,
  prefix: installationPrefix,
  /** Addresses objects as endpoint/bucket/key rather than bucket.endpoint/key, as most self-hosted services want. */
  pathStyle: z.boolean(),
  accessKeyId: pastedKey,
  secretAccessKey: pastedKey.optional(),
  /**
   * Who deletes old backups: lifecycle rules of the bucket, with keys that can only write; Pitrus, with a key that can
   * delete, which the interface then warns of on every page; or nobody.
   */
  retention: z.enum(RETENTION_MODES),
  /**
   * How many days before now a restore to any instant stays possible: what Pitrus keeps when it deletes, and what the
   * lifecycle rules it guides to keep. Thirty by default, and for a storage saved before it existed.
   */
  keepDays: z.number().int().min(1).max(3650).default(30),
});

/** The storage as the tool data keeps it. */
export const storage = storageInput.required({ secretAccessKey: true });

/**
 * The names typed to confirm a change of the retention that deletes backups or stops restoring instants: the name of
 * each database that would lose backups, or the path of the installation in the bucket when Pitrus cannot tell which
 * (docs/adr/0035, amended on 21/12/2026). Never kept.
 */
export const deletionConfirmation = z.array(z.string().max(500)).max(1000).optional();

/** The storage as the API takes it, with the typed confirmation of a change of the retention. */
export const storageChange = storageInput.extend({ deletionConfirmation });
export type Storage = z.infer<typeof storage>;

/** The storage, with its secret key kept out of reach of a log or a JSON answer. */
export interface StorageAccess extends Omit<Storage, "secretAccessKey"> {
  readonly secretAccessKey: Secret;
}

/**
 * The retention alone, as the API takes it when the rest of the storage stays as saved: who deletes old backups and
 * how many days stay restorable, with the same typed confirmation as a change of the whole storage. Never kept.
 */
export const retentionChange = z.strictObject({
  retention: storageInput.shape.retention,
  keepDays: z.number().int().min(1).max(3650),
  deletionConfirmation,
});

export const ALERT_FORMATS = ["discord", "slack", "json"] as const;

/** The alert channel as the API takes it: the address may be left out to keep the one set. */
export const alertChannelInput = z.strictObject({
  /** The shape of the message: a Discord or Slack incoming webhook, or plain JSON. */
  format: z.enum(ALERT_FORMATS),
  /** A webhook address carries its own secret: whoever has it can post to the channel. */
  url: serviceAddress.optional(),
});

export const alertChannel = alertChannelInput.required({ url: true });
export type AlertChannel = z.infer<typeof alertChannel>;

/** How often Pitrus asks for the keys, with the public key of the browser that then remembers them (docs/adr/0054). */
export const keyOpeningChange = z.strictObject({ keyOpening, browserKey: browserKey.optional() });

/** The place of a storage: where its objects are, whoever reads them. */
type Place = Pick<Storage, "endpoint" | "region" | "pathStyle" | "bucket" | "prefix">;

/** Whether two settings of the storage name the same place: its address, region, style of address, bucket, prefix. */
export function samePlace(
  given: Place | undefined,
  other: { readonly [K in keyof Place]?: Place[K] | undefined },
): boolean {
  if (given === undefined) return false;
  return (
    (other.endpoint ?? given.endpoint) === given.endpoint &&
    (other.region ?? given.region) === given.region &&
    (other.pathStyle ?? given.pathStyle) === given.pathStyle &&
    (other.bucket ?? given.bucket) === given.bucket &&
    (other.prefix ?? given.prefix) === given.prefix
  );
}

/** A change of the retention, with the place it is saved with when it changes it too. */
export type RetentionProposal = Pick<Storage, "retention" | "keepDays"> & {
  readonly [K in keyof Place]?: Place[K] | undefined;
};

/**
 * Whether saving the storage as proposed lets Pitrus delete more than the settings saved: Pitrus deletes after the
 * change, and did not before, or keeps less, or deletes at another place, whose chains no confirmation ever showed.
 * Decided on the settings alone, never on what Pitrus knows of the chains, so that a change saved before the chains
 * are known still asks for the typed confirmation (docs/adr/0035).
 */
export function deletesMore(
  saved: (Place & Pick<Storage, "retention" | "keepDays">) | undefined,
  proposed: RetentionProposal,
): boolean {
  if (proposed.retention !== "pitrus_deletes") return false;
  if (saved === undefined) return true;
  return saved.retention !== "pitrus_deletes" || proposed.keepDays < saved.keepDays || !samePlace(saved, proposed);
}

/**
 * Whether each name asked for was typed, once each, in any order: the server checks the names itself, as it checked
 * the bucket's name before (docs/adr/0035, amended on 21/12/2026). Nothing asked, nothing to type.
 */
export function namesTyped(asked: readonly string[], typed: readonly string[] | undefined): boolean {
  if (asked.length === 0) return true;
  if (typed?.length !== asked.length) return false;
  const left = [...asked].sort();
  const right = typed.map((name) => name.trim()).sort();
  return left.every((name, index) => name === right[index]);
}

/** The path of the installation in its bucket, as the screens show it: the bucket, then the prefix. */
export function installationPath(place: Pick<Storage, "bucket" | "prefix">): string {
  return place.prefix === "" ? place.bucket : `${place.bucket}/${place.prefix}`;
}

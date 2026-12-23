// Whether the history in the bucket is protected against erasure (architecture, section 6; docs/adr/0035): from the
// retention chosen and from what a check of the storage found that Pitrus's key can do. The screens warn of an
// unprotected history on every page, for as long as it lasts.

import type { BucketRule } from "./lifecycle.js";
import type { RetentionPolicy } from "./retention.js";

/** What a check of the storage found, through the key of the interface. Each field is undefined when it could not tell. */
export interface StorageInspection {
  readonly checkedAt: Date;
  /** Whether the key may delete an object of the installation. */
  readonly deletes?: boolean;
  /**
   * Whether a deletion by the key erases the object for good: the bucket keeps no versions, or the key may delete a
   * version too. False when the bucket keeps the deleted object as a version the key cannot delete.
   */
  readonly erases?: boolean;
  /** Whether the bucket keeps the versions of overwritten and deleted objects. */
  readonly versioning?: "enabled" | "suspended" | "off";
  /** The default object lock of the bucket, in days; null when it has none. */
  readonly objectLockDays?: number | null;
  /** The lifecycle rules of the bucket; an empty list when it has none. */
  readonly lifecycle?: readonly BucketRule[];
}

/**
 * Why the history is unprotected against erasure: Pitrus deletes, as the person chose; the key erases what it deletes,
 * or deletes without the check telling whether the bucket keeps what it deletes; no check of the key concluded yet,
 * which counts as unprotected until one proves that the key may not delete; or the bucket keeps no versions, so that a
 * key that only writes still erases an object by writing over it; or the check could not read whether it keeps them
 * (`versioning-unread`), unless the key's deletions proved that it does.
 */
export type HistoryExposure = "pitrus-deletes" | "key-erases" | "key-unchecked" | "overwrites" | "versioning-unread";

/**
 * Why the history is unprotected, or undefined when it is protected: a check of the storage found that the key may not
 * delete, or that the bucket keeps what it deletes as versions it cannot delete, in a bucket that keeps versions. A
 * check that failed keeps what the last one that concluded found: a failure never proves anything.
 */
export function historyExposure(
  policy: RetentionPolicy["kind"],
  inspection?: StorageInspection,
): HistoryExposure | undefined {
  if (policy === "pitrus") return "pitrus-deletes";
  if (inspection?.deletes === undefined) return "key-unchecked";
  if (inspection.deletes && inspection.erases !== false) return "key-erases";
  if (inspection.versioning === "off" || inspection.versioning === "suspended") return "overwrites";
  // A deletion the bucket kept as a version proved that it keeps versions; otherwise, only reading it does.
  if (inspection.versioning === undefined && !(inspection.deletes && inspection.erases === false)) {
    return "versioning-unread";
  }
  return undefined;
}

/** Whether the history is unprotected against erasure, which every page warns of: see {@link historyExposure}. */
export function historyUnprotected(policy: RetentionPolicy["kind"], inspection?: StorageInspection): boolean {
  return historyExposure(policy, inspection) !== undefined;
}

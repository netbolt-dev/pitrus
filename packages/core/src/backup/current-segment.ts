// The uploads of the current segment that the agent deletes once the segment is complete (architecture, section 7;
// docs/adr/0010-restore-window-schedule-and-retention.md). Each upload of the current segment is an object of its
// own, and at a change of chain the same segment exists under two keys: the earlier uploads with the old chain's key,
// the later ones with the new chain's. An index lists only the last upload, then the complete segment: the others are
// listed by no index, never used, and only take space.

import { type ChainIndex, listedObjects } from "../repository/chain-index.js";
import { escapeKeyPart, logPrefix } from "../repository/layout.js";

/** When stale uploads may be deleted. */
export interface StaleUploadOptions {
  /** The current time: the core never reads the clock. */
  readonly now: Date;
  /**
   * How long, in milliseconds, after the complete segment was listed its uploads are kept (glossary: grace period):
   * longer than a restore takes to download its log, so that a restore that read an older index part, which listed an
   * upload, still finds it.
   */
  readonly grace: number;
  /**
   * When the caller first saw each complete segment listed by a stored index part, by the key of the complete
   * segment. The agent records it as it stores its parts; after a restart, it counts the segments already listed as
   * seen at the restart. A complete segment it holds no time for has no stale upload yet.
   */
  readonly listedSince: ReadonlyMap<string, Date>;
}

// An upload of the current segment: `<log folder>/<segment>.<chain>.current-<upload>`, the segment escaped, without a
// dot. The first group is what the uploads of one segment share, under every chain key.
const UPLOAD_KEY = /^(.*\/[^/.]+\.)[a-z0-9]+(?:-[a-z0-9]+)*\.current-\d+$/u;

/**
 * The uploads of the current segment to delete among the keys stored under the log folders: those of a segment that
 * a verified index lists as complete, seen listed since at least the grace period, and that no verified index lists.
 * The grace runs from the listing of the complete segment, not from its receipt: an upload that lagged hours behind
 * the receipt is still read by restores until the grace has passed after its replacement was listed. An upload
 * that an index lists, such as the last one of a chain's closed index, is never stale.
 *
 * @param chains The verified chains of the database.
 * @param stored The keys found by listing the database's log folders.
 */
export function staleUploads(
  chains: readonly ChainIndex[],
  stored: Iterable<string>,
  options: StaleUploadOptions,
): readonly string[] {
  const listed = new Set<string>();
  const completed = new Map<string, number>();
  for (const index of chains) {
    for (const object of listedObjects(index)) {
      listed.add(object.key);
    }
    for (const segment of index.segments) {
      const listedAt = segment.complete ? options.listedSince.get(segment.object.key) : undefined;
      if (listedAt !== undefined) {
        const prefix = `${logPrefix(index.agent, index.database, index.lineage)}${escapeKeyPart(segment.name)}.`;
        completed.set(prefix, Math.max(completed.get(prefix) ?? 0, listedAt.getTime()));
      }
    }
  }
  const stale: string[] = [];
  const now = options.now.getTime();
  for (const key of stored) {
    const prefix = UPLOAD_KEY.exec(key)?.[1];
    const complete = prefix === undefined ? undefined : completed.get(prefix);
    if (complete !== undefined && now - complete >= options.grace && !listed.has(key)) {
      stale.push(key);
    }
  }
  return stale.sort();
}

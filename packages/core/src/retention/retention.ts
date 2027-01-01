// Retention: how long backups are kept, by one of the three choices of the architecture (section 6; docs/adr/
// 0010-restore-window-schedule-and-retention.md), computed without side effects from the chains a verification
// accepted and the current time, which the caller gives:
//
// - lifecycle rules set in the bucket delete objects by age, and Pitrus deletes nothing: the core computes the
//   window that really remains;
// - Pitrus deletes whole chains itself: never the newest one, an open one, the newest one that restores, nor one that
//   a restore within the kept duration needs;
// - nothing is deleted.
//
// A change of settings deletes nothing by itself: what a proposed policy would delete beyond the established one is a
// deletion of backups, shown, then confirmed by a typed confirmation. And the core tells an object that the retention
// removed from one that someone else deleted.

import { chainStart, chainsInOrder } from "../backup/log.js";
import {
  type ChainIndex,
  type IndexedBackup,
  type ListedObject,
  listedObjects,
  type ObjectRecord,
  segmentObjects,
} from "../repository/chain-index.js";
import { type ChainId, indexPartKey } from "../repository/layout.js";
import { mergeRanges, type RestoreWindow, restoreWindow, type WindowOptions } from "../restore/window.js";
import { timeRange, type TimeRange } from "../seams/values.js";

/** The place of an object in a chain, which a lifecycle rule selects objects by. */
export type ObjectPlace = "index" | "sealed-key" | "backup" | "basis" | "segment" | "current-segment";

/**
 * A lifecycle rule of the bucket: the objects of the places it selects are deleted once they are older than its age,
 * in milliseconds. The bucket selects them by what the agent marks each object with when it uploads it.
 */
export interface LifecycleRule {
  readonly places: readonly ObjectPlace[];
  readonly age: number;
  /**
   * The beginning of the keys it selects, relative to the repository: the folder of one database, for a rule of its own
   * (docs/adr/0063). Every key without one.
   */
  readonly prefix?: string;
  /** Until when it was in force, for a rule the bucket no longer holds: it deleted nothing after (`followRules`). */
  readonly until?: Date;
}

/**
 * How long backups are kept (glossary: retention):
 * - `lifecycle-rules`: by the rules of the bucket, Pitrus's keys only writing;
 * - `pitrus`: Pitrus deletes the chains no restore within `keep` milliseconds before now needs;
 * - `none`: nothing is deleted.
 */
export type RetentionPolicy =
  | { readonly kind: "lifecycle-rules"; readonly rules: readonly LifecycleRule[] }
  | { readonly kind: "pitrus"; readonly keep: number }
  | { readonly kind: "none" };

/** A chain Pitrus deletes, with the keys of its objects, in the order to delete them. */
export interface ChainDeletion {
  readonly chain: ChainId;
  /**
   * Its backups and their bases, the segments that no kept chain lists, its sealed key, then the parts of its index
   * from the last to the first: interrupted, the deletion leaves a readable index whose missing objects
   * {@link removedByRetention} explains, and resumes from it.
   */
  readonly keys: readonly string[];
}

/** What a retention policy deletes now, and what a proposed one would delete beyond it or stop restoring. */
export interface RetentionDeletions {
  /** What the established policy deletes now, without asking: the person chose it. */
  readonly established: readonly ChainDeletion[];
  /**
   * What adopting the proposed policy would delete beyond the established one: a deletion of backups, shown, then
   * confirmed by a typed confirmation, never a side effect of the change.
   */
  readonly added: readonly ChainDeletion[];
  /**
   * The instants the established policy keeps restorable and the proposed one would not, now: what lifecycle rules
   * would make the bucket delete, or Pitrus's deletions. Shown and confirmed with the added deletions; empty when the
   * change loses nothing.
   */
  readonly lostWindow: readonly TimeRange[];
}

function deletionOf(index: ChainIndex, kept: ReadonlySet<string>): ChainDeletion {
  const keys: string[] = [];
  for (const backup of index.backups) {
    keys.push(backup.object.key, ...(backup.basis === undefined ? [] : [backup.basis.key]));
  }
  for (const segment of index.segments) {
    for (const object of segmentObjects(segment)) {
      if (!kept.has(object.key)) {
        keys.push(object.key);
      }
    }
  }
  keys.push(index.sealedKeyObject.key);
  for (let part = index.parts - 1; part >= 0; part--) {
    keys.push(indexPartKey(index.agent, index.database, index.chain, part));
  }
  return { chain: index.chain, keys };
}

// Whether `ranges`, sorted and apart, cover every millisecond from `start` to `end`.
function covers(ranges: readonly { start: number; end: number }[], start: number, end: number): boolean {
  return ranges.some((range) => range.start <= start && range.end >= end);
}

/**
 * The chains Pitrus deletes when it keeps a restore to any instant of the `keep` milliseconds before the current
 * time: the oldest chains, as long as none of them is kept.
 *
 * A chain is kept when it is the newest chain; when it is open, its index not closed, as the chain the agent writes;
 * when it is the newest chain that restores to any instant, so that a new chain whose full backup is still running
 * never leaves the database with nothing to restore from; when it restores to some instant of the kept duration to
 * which no newer chain restores (a restore starts from the newest chain that restores to an instant); and when a kept
 * chain lists an object its key encrypts. Every chain after a kept one, in the order `previousChain` gives, is kept
 * too, so that the deletion always takes the oldest chains first.
 *
 * Of a database `abandoned`, which its agent no longer writes (a deactivated database, or an agent retired), the
 * newest chain and the newest that restores are not kept for themselves: every chain goes once no instant of the kept
 * duration needs it, and the database leaves the agent's settings once none is left (architecture, section 7).
 *
 * Both sides are prudent: what a chain restores to is read from what its index lists, every object usable, so that a
 * chain is never deleted because some of its objects are missing or refused; what the newer chains restore to is read
 * with the objects refused, so that a newer chain that cannot be used never stands in for an older one.
 *
 * @throws If the chains are not all of one database.
 */
export function chainsToDelete(
  chains: readonly ChainIndex[],
  keep: number,
  options: WindowOptions & { readonly abandoned?: boolean },
): readonly ChainDeletion[] {
  const ordered = chainsInOrder(chains);
  const abandoned = options.abandoned === true;
  if (ordered.length < (abandoned ? 1 : 2)) {
    return [];
  }
  const rangesOf = (given: WindowOptions) =>
    new Map(
      restoreWindow(ordered, given).chains.map((window) => [
        window.chain,
        { start: window.range.start.getTime(), end: window.range.end.getTime() },
      ]),
    );
  const listed = rangesOf({ engine: options.engine, now: options.now });
  const usable = rangesOf({
    engine: options.engine,
    now: options.now,
    ...(options.unusable === undefined ? {} : { unusable: options.unusable }),
  });
  const keptFrom = options.now.getTime() - keep;
  const keptTo = options.now.getTime();

  // The oldest chain kept: the newest, the open ones, the newest that restores, and those needed for an instant of
  // the kept duration, from the newest backwards. Of a database abandoned, nothing is written any more: neither the
  // newest chain nor the newest that restores is kept for itself, and the chains go once the kept duration is past.
  let oldest = abandoned ? ordered.length : ordered.length - 1;
  let restoring = abandoned;
  let newer: { start: number; end: number }[] = [];
  for (let i = ordered.length - 1; i >= 0; i--) {
    const index = ordered[i];
    if (index === undefined) {
      continue;
    }
    if (!index.closed) {
      oldest = i;
    }
    const window = usable.get(index.chain);
    if (window !== undefined && !restoring) {
      restoring = true;
      oldest = Math.min(oldest, i);
    }
    const own = listed.get(index.chain);
    if (own !== undefined) {
      const start = Math.max(own.start, keptFrom);
      const end = Math.min(own.end, keptTo);
      if (start <= end && !covers(newer, start, end)) {
        oldest = Math.min(oldest, i);
      }
    }
    if (window !== undefined) {
      newer = mergeRanges([...newer, window]);
    }
  }

  // The chains whose key encrypts an object a kept chain lists.
  for (let changed = true; changed;) {
    changed = false;
    const encrypting = new Set<ChainId>();
    for (const index of ordered.slice(oldest)) {
      for (const object of listedObjects(index)) {
        if ("encryptedWith" in object) {
          encrypting.add(object.encryptedWith);
        }
      }
    }
    const needed = ordered.findIndex((index) => encrypting.has(index.chain));
    if (needed !== -1 && needed < oldest) {
      oldest = needed;
      changed = true;
    }
  }

  const kept = new Set<string>(ordered.slice(oldest).flatMap((index) => listedObjects(index).map((o) => o.key)));
  return ordered.slice(0, oldest).map((index) => deletionOf(index, kept));
}

/**
 * The open chains that are not the newest: an open chain is kept, and every chain after it, so one the agent never
 * closed stops the retention from deleting anything newer than the chains before it. The screens signal it.
 */
export function blockingChains(chains: readonly ChainIndex[]): readonly ChainId[] {
  const ordered = chainsInOrder(chains);
  return ordered
    .slice(0, -1)
    .filter((index) => !index.closed)
    .map((index) => index.chain);
}

function deletionsOf(
  chains: readonly ChainIndex[],
  policy: RetentionPolicy,
  options: WindowOptions,
): readonly ChainDeletion[] {
  return policy.kind === "pitrus" ? chainsToDelete(chains, policy.keep, options) : [];
}

// The milliseconds of `ranges` that `remaining` does not cover, both sorted and apart.
function subtractRanges(ranges: readonly TimeRange[], remaining: readonly TimeRange[]): TimeRange[] {
  const lost: TimeRange[] = [];
  for (const range of ranges) {
    let start = range.start.getTime();
    const end = range.end.getTime();
    for (const kept of remaining) {
      const keptStart = kept.start.getTime();
      const keptEnd = kept.end.getTime();
      if (keptEnd < start || keptStart > end) {
        continue;
      }
      if (keptStart > start) {
        lost.push(timeRange(new Date(start), new Date(keptStart - 1)));
      }
      start = Math.max(start, keptEnd + 1);
    }
    if (start <= end) {
      lost.push(timeRange(new Date(start), new Date(end)));
    }
  }
  return lost;
}

/**
 * What the established retention policy deletes now, and what a proposed one would delete beyond it or stop
 * restoring. Only the `pitrus` policy makes Pitrus delete; with lifecycle rules the bucket deletes, so a change to
 * them shows the window it would lose, and with `none` nothing is deleted.
 *
 * @throws If the chains are not all of one database.
 */
export function retentionDeletions(
  chains: readonly ChainIndex[],
  policies: { readonly established: RetentionPolicy; readonly proposed?: RetentionPolicy },
  options: WindowOptions,
): RetentionDeletions {
  const established = deletionsOf(chains, policies.established, options);
  if (policies.proposed === undefined) {
    return { established, added: [], lostWindow: [] };
  }
  const deleted = new Set(established.map((deletion) => deletion.chain));
  const proposed = deletionsOf(chains, policies.proposed, options);
  return {
    established,
    added: proposed.filter((deletion) => !deleted.has(deletion.chain)),
    lostWindow: subtractRanges(
      remainingWindow(chains, policies.established, options).ranges,
      remainingWindow(chains, policies.proposed, options).ranges,
    ),
  };
}

/**
 * How far the storage's clock may be ahead of the agent's, which dates the parts of an index: an object the agent
 * listed at a time by its clock may have been created up to this much later by the storage's.
 */
export const STORAGE_CLOCK_MARGIN = 60 * 60_000;

// When an object of a chain was created, in milliseconds, bounded from either side.
//
// - `earliest`, so that an expiry is foreseen no later than the bucket applies it: a backup when it started, a segment
//   when its first byte was received, the index and the sealed key when the chain started. The agent creates the
//   chain's key a moment before its full backup starts: the index and the sealed key may be older by that moment.
// - `latest`, so that an absence is explained only once the bucket may really have expired the object: the agent
//   stores an object before the part that lists it, so an object was created by the time that part was written, give
//   or take the margin between the clocks. The sealed key is stored before the first part, written no later than any
//   object it lists; an index part, before the index's last part. Without the time of the part, the last part's.
function placedObjects(
  index: ChainIndex,
  bound: "earliest" | "latest",
): { key: string; place: ObjectPlace; created: number }[] {
  const start = chainStart(index);
  const written = index.written.getTime();
  const latest = (object: ObjectRecord | ListedObject) =>
    (("listed" in object ? object.listed : undefined)?.getTime() ?? written) + STORAGE_CLOCK_MARGIN;
  const listed = listedObjects(index).filter((object) => object !== index.sealedKeyObject);
  const firstListed = Math.min(written, ...listed.map((object) => latest(object) - STORAGE_CLOCK_MARGIN));
  const placed: { key: string; place: ObjectPlace; created: number }[] = [
    {
      key: index.sealedKeyObject.key,
      place: "sealed-key",
      created: bound === "earliest" ? start : firstListed + STORAGE_CLOCK_MARGIN,
    },
  ];
  for (let part = 0; part < index.parts; part++) {
    placed.push({
      key: indexPartKey(index.agent, index.database, index.chain, part),
      place: "index",
      created: bound === "earliest" ? start : written + STORAGE_CLOCK_MARGIN,
    });
  }
  const backup = (entry: IndexedBackup, object: ObjectRecord, place: ObjectPlace) => {
    placed.push({
      key: object.key,
      place,
      created: bound === "earliest" ? entry.times.start.getTime() : latest(object),
    });
  };
  for (const entry of index.backups) {
    backup(entry, entry.object, "backup");
    if (entry.basis !== undefined) {
      backup(entry, entry.basis, "basis");
    }
  }
  for (const segment of index.segments) {
    for (const object of segmentObjects(segment)) {
      placed.push({
        key: object.key,
        place: segment.complete ? "segment" : "current-segment",
        created: bound === "earliest" ? segment.received.start.getTime() : latest(object),
      });
    }
  }
  return placed;
}

function expired(
  chains: readonly ChainIndex[],
  rules: readonly LifecycleRule[],
  at: Date,
  bound: "earliest" | "latest",
): ReadonlySet<string> {
  const keys = new Set<string>();
  const time = at.getTime();
  const selects = (rule: LifecycleRule, object: { key: string; place: ObjectPlace; created: number }) =>
    rule.places.includes(object.place) &&
    object.key.startsWith(rule.prefix ?? "") &&
    object.created + rule.age <= Math.min(time, rule.until?.getTime() ?? time);
  for (const index of chains) {
    for (const object of placedObjects(index, bound)) {
      if (rules.some((rule) => selects(rule, object))) {
        keys.add(object.key);
      }
    }
  }
  return keys;
}

/**
 * The objects of the chains that lifecycle rules have deleted by an instant: those of a place a rule selects, older
 * than its age. A rule that selects the index or the sealed key takes the whole chain with them: no object of a chain
 * whose index is gone can be trusted, nor opened without its key.
 */
export function expiredObjects(
  chains: readonly ChainIndex[],
  rules: readonly LifecycleRule[],
  at: Date,
): ReadonlySet<string> {
  return expired(chains, rules, at, "earliest");
}

/**
 * The backups and the log of the chains that should have left the bucket by now, and are still there: older than an
 * age by the latest time they may have been created, and not among the keys gone. What no rule selects shows here, such
 * as an object stored before the agent marked them (docs/adr/0063).
 */
export function keptPastAge(
  chains: readonly ChainIndex[],
  age: number,
  options: { readonly now: Date; readonly gone: ReadonlySet<string> },
): readonly string[] {
  const latest = options.now.getTime() - age;
  return chains.flatMap((index) =>
    placedObjects(index, "latest")
      .filter(({ place, created }) => place !== "index" && place !== "sealed-key" && created <= latest)
      .map(({ key }) => key)
      .filter((key) => !options.gone.has(key)),
  );
}

/** Whether some backup or log of the chains is still in the bucket: an index stays there once all it lists is gone. */
export function holdsBackups(chains: readonly ChainIndex[], gone: ReadonlySet<string>): boolean {
  return chains.some((index) =>
    listedObjects(index).some((object) => object !== index.sealedKeyObject && !gone.has(object.key)),
  );
}

/** The rules a bucket holds, and those it held before that still explain an absence. */
export interface RulesHistory {
  readonly current: readonly LifecycleRule[];
  readonly past: readonly LifecycleRule[];
}

function sameRule(one: LifecycleRule, other: LifecycleRule): boolean {
  return (
    one.age === other.age &&
    (one.prefix ?? "") === (other.prefix ?? "") &&
    one.places.length === other.places.length &&
    one.places.every((place) => other.places.includes(place))
  );
}

/**
 * Follows the rules of the bucket from one look to the next (docs/adr/0063): a rule replaced by a longer one deleted
 * objects that the new one does not explain, so it is kept, in force until this look, for as long as it explains an
 * absence that no rule in force does. Without it, a kept duration made longer would read as damage to the repository.
 */
export function followRules(
  history: RulesHistory | undefined,
  rules: readonly LifecycleRule[],
  now: Date,
): RulesHistory {
  const replaced = (history?.current ?? [])
    .filter((rule) => !rules.some((given) => sameRule(rule, given)))
    .map((rule) => ({ ...rule, until: now }));
  const all: readonly LifecycleRule[] = [...rules, ...replaced, ...(history?.past ?? [])];
  // Up to when each rule explains: the objects created before.
  const reach = (rule: LifecycleRule) => (rule.until ?? now).getTime() - rule.age;
  const past = all.slice(rules.length).filter((rule, index) =>
    all.every(
      (other, position) =>
        position === rules.length + index ||
        !(rule.prefix ?? "").startsWith(other.prefix ?? "") ||
        !rule.places.every((place) => other.places.includes(place)) ||
        reach(other) < reach(rule) ||
        // Of two that explain as much, the first is kept.
        (reach(other) === reach(rule) && position > rules.length + index),
    ),
  );
  return { current: rules, past };
}

/** The chains whose index or sealed key is gone among the keys given. */
function lostChains(chains: readonly ChainIndex[], gone: ReadonlySet<string>): ReadonlySet<ChainId> {
  return new Set(
    chains
      .filter(
        (index) =>
          gone.has(index.sealedKeyObject.key) || gone.has(indexPartKey(index.agent, index.database, index.chain, 0)),
      )
      .map((index) => index.chain),
  );
}

/**
 * The restore window that really remains under a retention policy now: once the bucket's rules expired what they
 * select, which can take a full backup and keep the log after it, useless; or once Pitrus deleted the chains it
 * deletes. A rule can also take the index or the sealed key of a chain, and with them the whole chain.
 *
 * @throws If the chains are not all of one database.
 */
export function remainingWindow(
  chains: readonly ChainIndex[],
  policy: RetentionPolicy,
  options: WindowOptions,
): RestoreWindow {
  switch (policy.kind) {
    case "none":
      return restoreWindow(chains, options);
    case "pitrus": {
      const deleted = new Set(chainsToDelete(chains, policy.keep, options).map((deletion) => deletion.chain));
      return restoreWindow(
        chains.filter((index) => !deleted.has(index.chain)),
        options,
      );
    }
    case "lifecycle-rules": {
      const expired = expiredObjects(chains, policy.rules, options.now);
      const lost = lostChains(chains, expired);
      return restoreWindow(
        chains.filter((index) => !lost.has(index.chain)),
        { ...options, unusable: new Set([...(options.unusable ?? []), ...expired]) },
      );
    }
  }
}

/**
 * Which of the keys of absent objects the retention explains, so that the interface tells a deletion by the retention
 * from an attack: with lifecycle rules, objects the rules may have expired, dated as late as their index allows, so
 * that an object is explained only once even its latest possible creation is older than the rule's age (unlike
 * {@link expiredObjects}, which dates them as early as possible to foresee the window that remains); with Pitrus
 * deleting, objects of a chain it deletes; with nothing deleted, none. The retention is computed once for all the
 * keys.
 *
 * Computed on the chains as a previous verification saw them, which listed the objects, and with the objects the
 * latest one refused: a chain is never deleted because its own objects are missing (see `chainsToDelete`), so a
 * missing object never explains itself. A policy adopted after its added deletions were confirmed explains them, as
 * they are its own.
 *
 * @throws If the chains are not all of one database.
 */
export function removedByRetention(
  keys: Iterable<string>,
  chains: readonly ChainIndex[],
  policy: RetentionPolicy,
  options: WindowOptions & { readonly abandoned?: boolean },
): ReadonlySet<string> {
  let removed: ReadonlySet<string>;
  switch (policy.kind) {
    case "none":
      return new Set();
    case "lifecycle-rules":
      removed = expired(chains, policy.rules, options.now, "latest");
      break;
    case "pitrus":
      removed = new Set(chainsToDelete(chains, policy.keep, options).flatMap((deletion) => deletion.keys));
      break;
  }
  const explained = new Set<string>();
  for (const key of keys) {
    if (removed.has(key)) {
      explained.add(key);
    }
  }
  return explained;
}

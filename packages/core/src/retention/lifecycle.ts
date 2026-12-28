// The lifecycle rules of the bucket, which Pitrus guides and checks but never sets (architecture, section 6;
// docs/adr/0035): with them, Pitrus's keys only write, so Pitrus cannot write the rules itself. The guide gives the
// rules to set, one per place that may expire; the review reads the rules the bucket holds, as the storage adapter
// gives them back in neutral terms, and says what they would take and what they leave to grow.

import type { LifecycleRule, ObjectPlace } from "./retention.js";

/** The tag the agent marks each object with when its settings ask for it: its place in the repository. */
export const PLACE_TAG = "pitrus-place";

/**
 * The places an agent tags: those of a chain, and `state`, the agent's state. The certificate of an agent and the
 * tool backups carry no tag.
 */
export type TaggedPlace = ObjectPlace | "state";

/** The places of a chain a rule may expire: backups and log, never what makes a chain readable. */
export const EXPIRING_PLACES: readonly ObjectPlace[] = ["backup", "basis", "segment", "current-segment"];

/** The places a rule must never select: an index or a sealed key takes its whole chain. */
const NEVER_EXPIRED: readonly TaggedPlace[] = ["index", "sealed-key"];

/**
 * The place of the agents' states, which a rule may expire (docs/adr/0061): an agent writes its states under a new key
 * every sixty, and the newest key of an agent that writes is less than a minute old, so a rule only takes the keys it
 * superseded, or the last state of an agent silent as long as its backups are kept.
 */
const STATE_PLACE: TaggedPlace = "state";

/** The places the guide gives a rule to, and the review says kept for ever without one. */
const RULED_PLACES: readonly TaggedPlace[] = [...EXPIRING_PLACES, STATE_PLACE];

/** The folder of the tool backups, which the rules of the chains leave alone (docs/adr/0032). */
const INTERFACE_FOLDER = "interface/";
/** The folder of the restores' inputs, which a rule of its own expires (docs/adr/0040). */
const RESTORES_FOLDER = "restores/";

/**
 * After how many days the inputs of a restore expire, which Pitrus deletes at the restore's end when its key may: a
 * restore lasts hours, and one interrupted is resumed or cleaned up long before.
 */
export const RESTORE_INPUTS_DAYS = 7;

const DAY = 86_400_000;

/** A lifecycle rule as the bucket holds it, read back by the storage adapter in neutral terms. */
export interface BucketRule {
  /** The rule's name in the bucket. */
  readonly id: string;
  readonly enabled: boolean;
  /** The beginning of the keys it selects, relative to the bucket; empty for every key. */
  readonly prefix: string;
  /** The tags an object must all carry to be selected. */
  readonly tags: Readonly<Record<string, string>>;
  /** After how many days the current version of a selected object expires, if the rule expires them. */
  readonly expireAfterDays?: number;
  /** After how many days a version no longer current is deleted, in a bucket that keeps versions. */
  readonly expireNoncurrentAfterDays?: number;
  /** After how many days an upload in parts never completed is abandoned: never an object. */
  readonly abortIncompleteAfterDays?: number;
  /**
   * Whether the rule holds what Pitrus does not read: a filter by size, an expiry at a date, a transition to another
   * class of storage. Such a rule is reported, never guessed at.
   */
  readonly unread?: boolean;
}

/** What the guide takes. */
export interface LifecycleGuideInput {
  /** The installation's folder in the bucket: empty, or ending with `/`. */
  readonly prefix: string;
  /** The kept duration, in milliseconds: a restore to any instant of it stays possible. */
  readonly keep: number;
  /** How often each database takes a full backup, in milliseconds, which a chain spans. */
  readonly fullEvery: number;
}

/**
 * After how many days backups and log may expire for a restore to any instant of the kept duration to stay possible:
 * an object of a chain is needed while an instant of the kept duration is restored from that chain, which runs until
 * the next full backup, one schedule later, plus a day for a full backup that runs long or uploads that lag. The
 * bucket expires an object at the first midnight in UTC after its age, never before.
 */
export function lifecycleDays(input: Pick<LifecycleGuideInput, "keep" | "fullEvery">): number {
  return Math.ceil((input.keep + input.fullEvery) / DAY) + 1;
}

/**
 * How long a bucket that keeps versions keeps those no longer current: long enough for an alert to be read and acted
 * on when a stolen key overwrites objects, short enough not to bill the expired backups for long. Object lock is what
 * protects against an overwrite for good.
 */
export const NONCURRENT_DAYS = 7;

/**
 * How long an upload in parts that never completed is kept before the bucket abandons it: longer than any upload of
 * the agent lasts. A key that may not delete cannot abandon one itself, and the agent never counts on doing so.
 */
export const INCOMPLETE_UPLOAD_DAYS = 3;

/**
 * The rules Pitrus guides the person to set: one per place that may expire, under the installation's folder, the
 * agents' states with the same days as the backups, each also deleting the versions no longer current after
 * {@link NONCURRENT_DAYS} days in a bucket that keeps versions; one that expires the restores' inputs after
 * {@link RESTORE_INPUTS_DAYS} days; and one that abandons the uploads in parts never completed after
 * {@link INCOMPLETE_UPLOAD_DAYS} days.
 */
export function lifecycleGuide(input: LifecycleGuideInput): readonly BucketRule[] {
  const days = lifecycleDays(input);
  return [
    ...RULED_PLACES.map((place) => ({
      id: `pitrus-${place}`,
      enabled: true,
      prefix: input.prefix,
      tags: { [PLACE_TAG]: place },
      expireAfterDays: days,
      expireNoncurrentAfterDays: NONCURRENT_DAYS,
    })),
    // The inputs of the restores that a key which cannot delete left behind: their own folder, without a tag.
    {
      id: "pitrus-restore-inputs",
      enabled: true,
      prefix: `${input.prefix}${RESTORES_FOLDER}`,
      tags: {},
      expireAfterDays: RESTORE_INPUTS_DAYS,
      expireNoncurrentAfterDays: NONCURRENT_DAYS,
    },
    // Uploads in parts left incomplete, which some storages bill: a rule of its own, since it takes no tag.
    {
      id: "pitrus-incomplete-uploads",
      enabled: true,
      prefix: input.prefix,
      tags: {},
      abortIncompleteAfterDays: INCOMPLETE_UPLOAD_DAYS,
    },
  ];
}

/** What is wrong, or worth knowing, with the rules the bucket holds. */
export type LifecycleProblem =
  /** A rule selects indexes or sealed keys, or every object of a folder of chains: it takes whole chains. */
  | { readonly kind: "takes-chains"; readonly rule: string }
  /** A rule selects the agents' certificates: the agents seem silent, then unknown. */
  | { readonly kind: "takes-documents"; readonly rule: string }
  /** A rule that applies to the installation holds what Pitrus does not read. */
  | { readonly kind: "unread"; readonly rule: string }
  /** No rule expires these places: their objects are kept for ever. */
  | { readonly kind: "kept-for-ever"; readonly places: readonly TaggedPlace[] }
  /** Backups or log expire sooner than the kept duration needs: the window is shorter. */
  | { readonly kind: "too-short"; readonly rule: string; readonly days: number; readonly needed: number }
  /** The bucket keeps versions, and no rule deletes those no longer current: expired objects stay, and are billed. */
  | { readonly kind: "versions-kept" };

/** What the rules of the bucket do to the installation. */
export interface LifecycleReview {
  /** The rules as the retention computes with them (`remainingWindow`), each dated as early as the bucket may. */
  readonly rules: readonly LifecycleRule[];
  readonly problems: readonly LifecycleProblem[];
}

/** What the review takes. */
export interface LifecycleReviewInput extends LifecycleGuideInput {
  /** The rules the bucket holds. */
  readonly bucketRules: readonly BucketRule[];
  /** Whether the bucket keeps versions of overwritten and deleted objects; undefined when it could not be read. */
  readonly versioned?: boolean;
}

// Whether a rule's prefix reaches keys of the installation: one is the beginning of the other.
function overlaps(rulePrefix: string, prefix: string): boolean {
  return prefix.startsWith(rulePrefix) || rulePrefix.startsWith(prefix);
}

// Whether a rule's prefix reaches an agent's certificate, `<agent>/agent`.
function reachesDocuments(rulePrefix: string, prefix: string): boolean {
  if (rulePrefix.length <= prefix.length) return true;
  const rest = rulePrefix.slice(prefix.length);
  const slash = rest.indexOf("/");
  if (slash === -1) return true;
  return "agent".startsWith(rest.slice(slash + 1));
}

/**
 * Reads the rules of the bucket against the installation: which places they expire and after how long, and what in
 * them would take whole chains or the agents' certificates. Disabled rules, rules of other folders, rules that select
 * other tags, and rules of the tool backups' folder and of the restores' inputs are left out. A rule on the agents'
 * states is no problem, and their place is kept for ever without one.
 */
export function reviewLifecycleRules(input: LifecycleReviewInput): LifecycleReview {
  const rules: LifecycleRule[] = [];
  const problems: LifecycleProblem[] = [];
  const needed = lifecycleDays(input);
  const expired = new Set<TaggedPlace>();
  let deletesVersions = false;
  for (const rule of input.bucketRules) {
    if (!rule.enabled || !overlaps(rule.prefix, input.prefix)) continue;
    if (rule.prefix.startsWith(`${input.prefix}${INTERFACE_FOLDER}`)) continue;
    if (rule.prefix.startsWith(`${input.prefix}${RESTORES_FOLDER}`)) continue;
    const tags = Object.entries(rule.tags);
    const place = rule.tags[PLACE_TAG];
    // A rule that asks for another tag, or two, selects none of Pitrus's objects, which carry one tag at most.
    if (tags.length > 1 || (tags.length === 1 && place === undefined)) continue;
    if (rule.expireNoncurrentAfterDays !== undefined) deletesVersions = true;
    if (rule.unread === true) {
      problems.push({ kind: "unread", rule: rule.id });
      continue;
    }
    if (rule.expireAfterDays === undefined) continue;
    if (place === undefined) {
      // No tag: every object of the folder, indexes, sealed keys, states and certificates with it.
      problems.push({ kind: "takes-chains", rule: rule.id });
      if (reachesDocuments(rule.prefix, input.prefix)) problems.push({ kind: "takes-documents", rule: rule.id });
      rules.push({ places: ["index", "sealed-key", ...EXPIRING_PLACES], age: rule.expireAfterDays * DAY });
      expired.add(STATE_PLACE);
      continue;
    }
    if ((NEVER_EXPIRED as readonly string[]).includes(place)) {
      problems.push({ kind: "takes-chains", rule: rule.id });
      rules.push({ places: [place as ObjectPlace], age: rule.expireAfterDays * DAY });
      continue;
    }
    if (place === STATE_PLACE) {
      expired.add(STATE_PLACE);
      continue;
    }
    if (!(EXPIRING_PLACES as readonly string[]).includes(place)) continue;
    rules.push({ places: [place as ObjectPlace], age: rule.expireAfterDays * DAY });
    expired.add(place as ObjectPlace);
    if (rule.expireAfterDays < needed) {
      problems.push({ kind: "too-short", rule: rule.id, days: rule.expireAfterDays, needed });
    }
  }
  const kept = RULED_PLACES.filter((place) => !expired.has(place));
  if (kept.length > 0) problems.push({ kind: "kept-for-ever", places: kept });
  if (input.versioned === true && !deletesVersions) problems.push({ kind: "versions-kept" });
  return { rules, problems };
}

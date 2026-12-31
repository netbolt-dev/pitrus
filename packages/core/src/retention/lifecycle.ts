// The lifecycle rules of the bucket, which Pitrus guides and checks but never sets (architecture, section 6;
// docs/adr/0035): with them, Pitrus's keys only write, so Pitrus cannot write the rules itself. The guide gives the
// rules to set, one per place that may expire; the review reads the rules the bucket holds, as the storage adapter
// gives them back in neutral terms, and says what they would take and what they leave to grow. A database may keep its
// backups for less than the others (docs/adr/0063): the guide adds rules limited to its folder, and the review reads
// each rule for the folders it reaches alone. Where two rules select an object, the shorter one applies.

import { type AgentId, type DatabaseId, databasePrefix, statesPrefix } from "../repository/layout.js";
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

/** The folder of a database's backups, whether the database is still protected or not (docs/adr/0063). */
export interface DatabaseFolder {
  readonly agent: AgentId;
  readonly database: DatabaseId;
}

/** A database's folder, with the kept duration of its own when it has one, in milliseconds. */
export interface DatabaseRetention extends DatabaseFolder {
  readonly keep?: number;
}

/**
 * The kept duration that applies to a database: its own when it has one, never longer than the general one, which a
 * change may have brought under it (docs/adr/0063).
 */
export function keptDuration(general: number, own: number | undefined): number {
  return own === undefined ? general : Math.min(general, own);
}

/** What the guide takes. */
export interface LifecycleGuideInput {
  /** The installation's folder in the bucket: empty, or ending with `/`. */
  readonly prefix: string;
  /** The general kept duration, in milliseconds: a restore to any instant of it stays possible. */
  readonly keep: number;
  /** How often each database takes a full backup, in milliseconds, which a chain spans. */
  readonly fullEvery: number;
  /** The databases whose folder holds, or will hold, backups: those with a kept duration of their own get their rules. */
  readonly databases?: readonly DatabaseRetention[];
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

/** The databases kept for less than the others, with the days after which their backups and their log may expire. */
function keptForLess(input: LifecycleGuideInput): readonly (DatabaseFolder & { readonly days: number })[] {
  const general = lifecycleDays(input);
  return (input.databases ?? [])
    .map(({ agent, database, keep }) => ({
      agent,
      database,
      days: lifecycleDays({ keep: keptDuration(input.keep, keep), fullEvery: input.fullEvery }),
    }))
    .filter(({ days }) => days < general);
}

/** Abandons the uploads in parts left incomplete, which some storages bill: a rule of its own, since it takes no tag. */
function incompleteUploads(prefix: string): BucketRule {
  return {
    id: "pitrus-incomplete-uploads",
    enabled: true,
    prefix,
    tags: {},
    abortIncompleteAfterDays: INCOMPLETE_UPLOAD_DAYS,
  };
}

/**
 * The rules Pitrus guides the person to set: one per place that may expire, under the installation's folder, the
 * agents' states with the same days as the backups, each also deleting the versions no longer current after
 * {@link NONCURRENT_DAYS} days in a bucket that keeps versions; one that expires the restores' inputs after
 * {@link RESTORE_INPUTS_DAYS} days; one that abandons the uploads in parts never completed after
 * {@link INCOMPLETE_UPLOAD_DAYS} days; and, for each database kept for less than the others, the rules of a chain's
 * places again, limited to its folder, with fewer days: the shorter rule applies there, and nowhere else.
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
    incompleteUploads(input.prefix),
    ...keptForLess(input).flatMap(({ agent, database, days: own }) =>
      EXPIRING_PLACES.map((place) => ({
        id: `pitrus-${place}-${database}`,
        enabled: true,
        prefix: `${input.prefix}${databasePrefix(agent, database)}`,
        tags: { [PLACE_TAG]: place },
        expireAfterDays: own,
        expireNoncurrentAfterDays: NONCURRENT_DAYS,
      })),
    ),
  ];
}

/**
 * The rules Pitrus guides the person to set when Pitrus deletes the old backups itself (docs/adr/0063): in a bucket
 * that keeps versions, a deletion by Pitrus only hides an object, whose version stays for ever without a rule. None of
 * them expires a current object.
 */
export function deletedVersionsGuide(prefix: string): readonly BucketRule[] {
  return [
    {
      id: "pitrus-deleted-versions",
      enabled: true,
      prefix,
      tags: {},
      expireNoncurrentAfterDays: NONCURRENT_DAYS,
    },
    incompleteUploads(prefix),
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
  /**
   * Backups or log expire sooner than the kept duration needs: the window is shorter. Of the database named when the
   * rule is limited to its folder.
   */
  | {
      readonly kind: "too-short";
      readonly rule: string;
      readonly days: number;
      readonly needed: number;
      readonly folder?: DatabaseFolder;
    }
  /**
   * A database with a kept duration of its own whose backups or log expire later than it says, after `days`, or never
   * without them: the rules of its folder are missing, or longer (docs/adr/0063).
   */
  | {
      readonly kind: "kept-too-long";
      readonly folder: DatabaseFolder;
      readonly places: readonly ObjectPlace[];
      readonly days?: number;
      readonly needed: number;
    }
  /**
   * The bucket keeps versions, and no rule deletes those no longer current: expired objects stay, and are billed. Of
   * the database named when it has a kept duration of its own, and the rules delete its versions, but too late.
   */
  | { readonly kind: "versions-kept"; readonly folder?: DatabaseFolder };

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

/** A rule of the bucket that reaches the chains of the installation, its prefix relative to the installation's folder. */
interface ReachingRule {
  readonly rule: BucketRule;
  readonly prefix: string;
  /** The place it selects; undefined for a rule without a tag, which selects every one. */
  readonly place: string | undefined;
}

// The enabled rules that reach the chains or the states of the installation: rules of other folders, rules that select
// other tags, and rules of the tool backups' folder and of the restores' inputs are left out.
function reachingRules(bucketRules: readonly BucketRule[], installation: string): readonly ReachingRule[] {
  return bucketRules.flatMap((rule) => {
    if (!rule.enabled || !overlaps(rule.prefix, installation)) return [];
    const prefix = rule.prefix.slice(installation.length);
    if (prefix.startsWith(INTERFACE_FOLDER) || prefix.startsWith(RESTORES_FOLDER)) return [];
    const tags = Object.keys(rule.tags);
    const place = rule.tags[PLACE_TAG];
    // A rule that asks for another tag, or two, selects none of Pitrus's objects, which carry one tag at most.
    if (tags.length > 1 || (tags.length === 1 && place === undefined)) return [];
    return [{ rule, prefix, place }];
  });
}

// The fewest days among the rules that select every object of a place under a folder; undefined without any.
function fewestDays(
  rules: readonly ReachingRule[],
  folder: string,
  place: TaggedPlace,
  days: (rule: BucketRule) => number | undefined,
): number | undefined {
  const found = rules
    .filter((given) => folder.startsWith(given.prefix) && (given.place === undefined || given.place === place))
    .flatMap((given) => days(given.rule) ?? []);
  return found.length === 0 ? undefined : Math.min(...found);
}

// The most days of a list where a missing value stands for ever.
function latest(days: readonly (number | undefined)[]): number | undefined {
  return days.includes(undefined) ? undefined : Math.max(...days.flatMap((value) => value ?? []));
}

const expiry = (rule: BucketRule) => (rule.unread === true ? undefined : rule.expireAfterDays);
const versionExpiry = (rule: BucketRule) => rule.expireNoncurrentAfterDays;

/** When the rules of the bucket let go of a database's backups and log: the slowest of the places of a chain. */
export interface FolderExpiry {
  /** After how many days an object expires; undefined when some never does. */
  readonly days?: number;
  /** After how many days a version no longer current is deleted; undefined when some never is. */
  readonly versionDays?: number;
}

/**
 * When the rules the bucket holds let go of the backups and the log of a database, or of those of a database no rule
 * names, without a folder.
 */
export function folderExpiry(
  bucketRules: readonly BucketRule[],
  installation: string,
  folder?: DatabaseFolder,
): FolderExpiry {
  const rules = reachingRules(bucketRules, installation);
  const under = folder === undefined ? "" : databasePrefix(folder.agent, folder.database);
  const days = latest(EXPIRING_PLACES.map((place) => fewestDays(rules, under, place, expiry)));
  const versionDays = latest(EXPIRING_PLACES.map((place) => fewestDays(rules, under, place, versionExpiry)));
  return { ...(days === undefined ? {} : { days }), ...(versionDays === undefined ? {} : { versionDays }) };
}

/**
 * Reads the rules of the bucket against the installation: which places they expire and after how long, and what in
 * them would take whole chains or the agents' certificates. Disabled rules, rules of other folders, rules that select
 * other tags, and rules of the tool backups' folder and of the restores' inputs are left out. A rule on the agents'
 * states is no problem, and their place is kept for ever without one. A rule limited to a folder counts for that
 * folder alone: a place is kept for ever unless a rule expires it in the whole installation, or in the folder of each
 * database given; a rule limited to a database's folder is compared with the kept duration of that database; and a
 * database with a kept duration of its own is told when its backups outlive it.
 */
export function reviewLifecycleRules(input: LifecycleReviewInput): LifecycleReview {
  const rules: LifecycleRule[] = [];
  const problems: LifecycleProblem[] = [];
  const needed = lifecycleDays(input);
  const databases = input.databases ?? [];
  const reaching = reachingRules(input.bucketRules, input.prefix);
  const age = (days: number, prefix: string) => ({ age: days * DAY, ...(prefix === "" ? {} : { prefix }) });
  for (const { rule, prefix, place } of reaching) {
    if (rule.unread === true) {
      problems.push({ kind: "unread", rule: rule.id });
      continue;
    }
    if (rule.expireAfterDays === undefined) continue;
    if (place === undefined) {
      // No tag: every object of the folder, indexes, sealed keys, states and certificates with it.
      problems.push({ kind: "takes-chains", rule: rule.id });
      if (reachesDocuments(rule.prefix, input.prefix)) problems.push({ kind: "takes-documents", rule: rule.id });
      rules.push({ places: ["index", "sealed-key", ...EXPIRING_PLACES], ...age(rule.expireAfterDays, prefix) });
      continue;
    }
    if ((NEVER_EXPIRED as readonly string[]).includes(place)) {
      problems.push({ kind: "takes-chains", rule: rule.id });
      rules.push({ places: [place as ObjectPlace], ...age(rule.expireAfterDays, prefix) });
      continue;
    }
    if (!(EXPIRING_PLACES as readonly string[]).includes(place)) continue;
    rules.push({ places: [place as ObjectPlace], ...age(rule.expireAfterDays, prefix) });
    const owner = databases.find(({ agent, database }) => prefix.startsWith(databasePrefix(agent, database)));
    const asked =
      owner === undefined
        ? needed
        : lifecycleDays({ keep: keptDuration(input.keep, owner.keep), fullEvery: input.fullEvery });
    if (rule.expireAfterDays < asked) {
      problems.push({
        kind: "too-short",
        rule: rule.id,
        days: rule.expireAfterDays,
        needed: asked,
        ...(owner === undefined ? {} : { folder: { agent: owner.agent, database: owner.database } }),
      });
    }
  }
  // Whether rules select a place everywhere: in the whole installation, or in the folder of each database known.
  const everywhere = (place: TaggedPlace, days: (rule: BucketRule) => number | undefined) => {
    if (fewestDays(reaching, "", place, days) !== undefined) return true;
    const folders = databases.map(({ agent, database }) =>
      place === STATE_PLACE ? statesPrefix(agent) : databasePrefix(agent, database),
    );
    return folders.length > 0 && folders.every((folder) => fewestDays(reaching, folder, place, days) !== undefined);
  };
  const kept = RULED_PLACES.filter((place) => !everywhere(place, expiry));
  if (kept.length > 0) problems.push({ kind: "kept-for-ever", places: kept });
  // A place kept for ever is told already: its versions add nothing, as long as a rule deletes those of the others.
  const versionsKept =
    input.versioned === true &&
    (reaching.every(({ rule }) => versionExpiry(rule) === undefined) ||
      EXPIRING_PLACES.some((place) => !kept.includes(place) && !everywhere(place, versionExpiry)));
  if (versionsKept) problems.push({ kind: "versions-kept" });
  for (const { agent, database, days } of keptForLess(input)) {
    const under = databasePrefix(agent, database);
    const folder = { agent, database };
    const found = EXPIRING_PLACES.map((place) => ({ place, days: fewestDays(reaching, under, place, expiry) }));
    const late = found.filter((given) => given.days === undefined || given.days > days);
    if (late.length > 0) {
      const last = latest(late.map((given) => given.days));
      problems.push({
        kind: "kept-too-long",
        folder,
        places: late.map((given) => given.place),
        ...(last === undefined ? {} : { days: last }),
        needed: days,
      });
    }
    // As above, of the places the rules expire: one kept for ever is told already.
    const versionDays = latest(
      found
        .filter((given) => given.days !== undefined)
        .map(({ place }) => fewestDays(reaching, under, place, versionExpiry)),
    );
    if (input.versioned === true && !versionsKept && (versionDays === undefined || versionDays > NONCURRENT_DAYS)) {
      problems.push({ kind: "versions-kept", folder });
    }
  }
  return { rules, problems };
}

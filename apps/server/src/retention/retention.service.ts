import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  AccessDeniedError,
  type AgentId,
  agentId,
  bucketErasureDays,
  type BucketRule,
  type ChainIndex,
  chainPath,
  chainsByDatabase,
  type DatabaseFolder,
  type DatabaseId,
  databaseId,
  type DatabaseRetention,
  deletedVersionsGuide,
  type ErasureContext,
  type ErasureMargins,
  erasedAfterDays,
  erasureMargins,
  explainAbsences,
  folderExpiry,
  followRules,
  historyExposure,
  type HistoryExposure,
  holdsBackups,
  keptDuration,
  keptPastAge,
  lifecycleDays,
  lifecycleGuide,
  type LifecycleProblem,
  type LifecycleRule,
  type RepositoryReport,
  repositoryRetention,
  type RetentionBlock,
  retentionDeletions,
  type RetentionPolicy,
  reviewLifecycleRules,
  type StorageInspection,
  type TimeRange,
} from "@pitrus/core";
import { S3StorageError } from "@pitrus/storage-s3";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { AuditLogService } from "../audit/audit-log.service.js";
import { monitoring, protectedDatabases } from "../database/schema.js";
import { CLOCK, type Clock } from "../clock.js";
import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { MONITORING_PORTS, type MonitoringPorts } from "../monitoring/monitoring.ports.js";
import type { Actor } from "../keys/keys.service.js";
import { OutboundAddresses } from "../outbound/outbound-addresses.js";
import { ApiError } from "../security/api-error.js";
import { AGENT_SCHEDULE } from "../registry/agent-schedule.js";
import { labelOf } from "../registry/labels.js";
import {
  deletesMore,
  installationPath,
  type RetentionMode,
  type RetentionProposal,
  samePlace,
} from "../settings/settings.js";
import type { StorageAccess } from "../settings/settings.js";
import { SettingsService } from "../settings/settings.service.js";
import { lastOwnKeepDays, type OwnRetention, ownRetentions, writeOwnRetention } from "./own-retention.js";

const DAY = 86_400_000;
/**
 * Pitrus deletes once a day, after the first round of the monitoring of the day, as it deletes the tool backups once a
 * day (docs/adr/0032): the kept duration counts in days.
 */
export const RETENTION_EVERY = DAY;
/** Nothing is deleted in the 24 hours after a change of the choice or the kept duration (docs/adr/0035). */
export const RETENTION_GRACE = DAY;
/** The key and the bucket's settings are checked once a day, and when the storage is saved. */
export const INSPECTION_EVERY = DAY;
/**
 * And once an hour while the bucket does not follow the kept duration of its own a database has (docs/adr/0063): the
 * person may just have set its rules, and an alert must not rest on a check a day old.
 */
export const INSPECTION_WHILE_MISMATCHED = DAY / 24;
/** How long the bucket may keep a database's backups otherwise than set before the alert channel says it. */
export const MISMATCH_ALERTS_AFTER = DAY;
/**
 * How long after its rules were first seen right, and past the day they expire it, an object of a database with a kept
 * duration of its own may still be in the bucket, which deletes in the background.
 */
export const LATE_DELETION_DAYS = 2;

type Name = (typeof monitoring.$inferSelect)["name"];

const inspectionSchema = z.object({
  checkedAt: z.iso.datetime(),
  deletes: z.boolean().optional(),
  erases: z.boolean().optional(),
  versioning: z.enum(["enabled", "suspended", "off"]).optional(),
  objectLockDays: z.number().int().nonnegative().nullable().optional(),
  lifecycle: z
    .array(
      z.object({
        id: z.string(),
        enabled: z.boolean(),
        prefix: z.string(),
        tags: z.record(z.string(), z.string()),
        expireAfterDays: z.number().int().nonnegative().optional(),
        expireNoncurrentAfterDays: z.number().int().nonnegative().optional(),
        abortIncompleteAfterDays: z.number().int().nonnegative().optional(),
        unread: z.boolean().optional(),
      }),
    )
    .optional(),
  failed: z.boolean().optional(),
  /** The place and the key checked, without the secret: a check of another place or key tells nothing of this one. */
  of: z.string().optional(),
});
type StoredInspection = z.infer<typeof inspectionSchema>;

/**
 * A chain Pitrus deletes, recorded before its first object goes, with the keys of its objects: a deletion cut short
 * resumes from the record, and every absence it leaves is explained, whatever the index left reads like.
 */
const deletionSchema = z.object({
  agent: z.string(),
  at: z.iso.datetime(),
  keys: z.array(z.string()),
  done: z.boolean(),
});
type DeletionRecord = z.infer<typeof deletionSchema>;
const deletedSchema = z.record(z.string(), deletionSchema);
const stateSchema = z.object({
  lastRunAt: z.iso.datetime().optional(),
  /** Why the last run stopped, as a neutral word: never an error's message. */
  failure: z.enum(["refused", "storage"]).optional(),
  deletedChains: z.number().int().nonnegative().optional(),
});
type RetentionState = z.infer<typeof stateSchema>;
const ruleSchema = z.object({
  places: z.array(z.enum(["index", "sealed-key", "backup", "basis", "segment", "current-segment"])),
  age: z.number(),
  prefix: z.string().optional(),
});
/** The rules of the bucket at the last look, and those it held before that still explain an absence (docs/adr/0063). */
const rulesSchema = z.object({
  /** The bucket and the folder they were read in: those of another place explain nothing here. */
  of: z.string(),
  current: z.array(ruleSchema),
  past: z.array(ruleSchema.extend({ until: z.iso.datetime() })),
});
/** Since when the bucket follows, or not, the kept duration of its own each database has, by `<agent>/<database>`. */
const watchSchema = z.record(
  z.string(),
  z.object({ asked: z.string(), followed: z.boolean(), since: z.iso.datetime() }),
);

/** A database a proposed change of the retention would delete backups of, or stop restoring. */
export interface RetentionChange {
  readonly agent: AgentId;
  readonly database: DatabaseId;
  readonly databaseName?: string;
  /** How many chains Pitrus would delete beyond what the established retention deletes. */
  readonly chains: number;
  /** The instants the established retention keeps restorable and the proposed one would not. */
  readonly lostWindow: readonly TimeRange[];
}

/** The two ways to let go of old backups, by their name in the settings. */
export type ErasingMode = Exclude<RetentionMode, "keep_everything">;

/**
 * Something wrong with what the bucket deletes: with its rules; or a database with a kept duration of its own that
 * still has backups older than its rules allow, as when they were stored without the mark the rules select by.
 */
export type RetentionProblem =
  LifecycleProblem | { readonly kind: "kept-past"; readonly folder: DatabaseFolder; readonly objects: number };

/** How long a database is kept, and after how long what it deleted has left its backups (docs/adr/0063). */
export interface DatabaseRetentionStatus extends DatabaseFolder {
  /** Its own kept duration, as set, even once the general one is shorter. */
  readonly ownKeepDays: number | null;
  /** The kept duration that applies to it. */
  readonly keepDays: number | null;
  /** The delay as the bucket stands, from its rules when they were read; null when some of it never goes. */
  readonly erasedAfterDays: number | null;
  /** What makes the delay of another duration, once the rules are set; null when some of it never goes. */
  readonly margins: ErasureMargins | null;
}

/** What the screens show of the retention. */
export interface RetentionStatus {
  readonly mode: RetentionMode | undefined;
  readonly keepDays: number | undefined;
  readonly historyUnprotected: boolean;
  /** Why the history is unprotected, when it is. */
  readonly exposure?: HistoryExposure;
  readonly inspection?: StorageInspection & { readonly failed?: boolean };
  /**
   * What is wrong with what the bucket deletes: its rules read against the installation, with lifecycle rules chosen
   * and the rules read; with Pitrus deleting, what keeps a database past the kept duration of its own.
   */
  readonly problems?: readonly RetentionProblem[];
  /**
   * What makes the delay of a general duration, for each way to let go of old backups, of the databases that follow
   * it: that of the slowest. Null when the versions Pitrus's deletions leave are never deleted.
   */
  readonly margins: Readonly<Record<ErasingMode, ErasureMargins | null>>;
  /** That delay as the bucket stands; null when some of the backups never go. */
  readonly erasedAfterDays: number | null;
  /** Every database Pitrus protects, or protected. */
  readonly databases: readonly DatabaseRetentionStatus[];
  /** Until when nothing is deleted, after a change of the choice or the kept duration. */
  readonly deletingFrom?: Date;
  readonly lastRunAt?: Date;
  readonly failure?: "refused" | "storage";
  /** The databases an old open chain stops the deletions of. */
  readonly blocked: readonly RetentionBlock[];
}

function toInspection(stored: StoredInspection): StorageInspection & { readonly failed?: boolean } {
  const { checkedAt, of: _of, ...rest } = stored;
  return { ...rest, checkedAt: new Date(checkedAt) } as StorageInspection & { readonly failed?: boolean };
}

/** The place and the key a check reads, without the secret. */
function checkedPlace(
  storage: Pick<StorageAccess, "endpoint" | "region" | "bucket" | "prefix" | "accessKeyId">,
): string {
  return [storage.endpoint, storage.region, storage.bucket, storage.prefix, storage.accessKeyId].join("\n");
}

const pathOf = ({ agent, database }: DatabaseFolder) => `${agent}/${database}`;

/** A choice of retention: the general one, and the kept durations of their own that databases have. */
interface Choice {
  readonly mode: RetentionMode;
  readonly keepDays: number;
  readonly prefix: string;
  readonly own: ReadonlyMap<string, Pick<OwnRetention, "agent" | "database" | "keepDays">>;
}

/** What a database about to be protected may choose its kept duration from (docs/adr/0063). */
export interface OfferedRetention {
  readonly mode: RetentionMode;
  /** The general duration; null before the storage is set. */
  readonly keepDays: number | null;
  /** The duration of its own it had when it was last protected, if it had one. */
  readonly ownKeepDays: number | null;
  /** What makes the delay before what it deletes has left its backups; null when some of it never goes. */
  readonly margins: ErasureMargins | null;
}

/** A change of the kept duration of a database's own: null, and it follows the general one. */
export interface OwnChange {
  readonly databaseId: string;
  readonly keepDays: number | null;
}

/** What a change of the retention would delete beyond the established one, as the screens show it. */
export interface RetentionPreview {
  /**
   * Whether the change asks for the typed confirmation: it lets Pitrus delete more than the settings saved, by the
   * settings alone (see `deletesMore`), whatever Pitrus knows of the chains.
   */
  readonly confirmationNeeded: boolean;
  /**
   * Whether the databases listed are all those the change deletes from: false before a round verified the repository
   * since the server started, or when the interface lacks the engine of some database. The change may then delete more.
   */
  readonly known: boolean;
  readonly changes: readonly RetentionChange[];
}

/**
 * The retention of the backups (architecture, section 6; docs/adr/0010, docs/adr/0035): what a round of the
 * monitoring tells of the absences it found, the deletions Pitrus runs when it deletes, the check of the key and of
 * the bucket's settings, and what a change of the choice would delete. It never deletes as a side effect of a change
 * of settings: a run deletes only what the established retention lets go, at most once an hour, and never in the 24
 * hours after the choice or the kept duration changed. A database may be kept for less than the others
 * (docs/adr/0063): its own duration holds for the folder of its backups, in the rules guided, in what they explain, and
 * in what Pitrus deletes.
 */
@Injectable()
export class RetentionService {
  readonly #log = new Logger("Retention");
  /** The chains the last round verified, and the objects it refused: what the next computations start from. */
  #chains: readonly ChainIndex[] = [];
  /** The objects the last round found missing: what is left of each database is read from the others. */
  #gone: ReadonlySet<string> = new Set();
  /** The databases with a kept duration of their own that still have backups older than their rules allow. */
  #late: readonly (RetentionProblem & { readonly kind: "kept-past" })[] = [];
  /** Whether the last round found a database the bucket does not keep as set. */
  #mismatched = false;
  #unusable: ReadonlySet<string> = new Set();
  #blocked: readonly RetentionBlock[] = [];
  /** Whether a round verified the repository since the server started: until then, the chains are not known. */
  #verified = false;
  /** Whether the last round found a database whose engine the interface lacks. */
  #engineMissing = false;
  #running: Promise<void> | undefined;

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(MONITORING_PORTS) private readonly ports: MonitoringPorts,
    @Inject(OutboundAddresses) private readonly outbound: OutboundAddresses,
    @Inject(AuditLogService) private readonly audit: AuditLogService,
  ) {}

  /**
   * The retention the settings establish for a database, with the bucket's rules as last read when they choose
   * lifecycle rules.
   */
  policy(agent: AgentId, database: DatabaseId): RetentionPolicy {
    return this.#policies(this.#choice())(agent, database);
  }

  #choice(): Choice | undefined {
    const storage = this.settings.storage();
    if (storage === undefined) return undefined;
    return {
      mode: storage.retention,
      keepDays: storage.keepDays,
      prefix: storage.prefix,
      own: ownRetentions(this.database),
    };
  }

  /** The retention of each database under a choice; by default with the bucket's rules as last read. */
  #policies(
    choice: Choice | undefined,
    rules?: readonly LifecycleRule[],
  ): (agent: AgentId, database: DatabaseId) => RetentionPolicy {
    if (choice === undefined || choice.mode === "keep_everything") return () => ({ kind: "none" });
    if (choice.mode === "pitrus_deletes") {
      return (agent, database) => ({
        kind: "pitrus",
        keep: keptDuration(choice.keepDays, choice.own.get(pathOf({ agent, database }))?.keepDays) * DAY,
      });
    }
    // Rules not read yet: the bucket deletes what the guide makes it delete, as far as Pitrus knows.
    const policy: RetentionPolicy = {
      kind: "lifecycle-rules",
      rules: rules ?? this.#review(choice)?.rules ?? this.#guidedRules(choice),
    };
    return () => policy;
  }

  #guideInput(choice: Choice) {
    return {
      prefix: `${choice.prefix}/`,
      keep: choice.keepDays * DAY,
      fullEvery: AGENT_SCHEDULE.fullEvery,
      databases: this.#folders(choice.own),
    };
  }

  /** The rules as the retention computes with them, once those of the guide are in the bucket. */
  #guidedRules(choice: Choice): readonly LifecycleRule[] {
    const input = this.#guideInput(choice);
    return reviewLifecycleRules({ ...input, bucketRules: lifecycleGuide(input) }).rules;
  }

  #review(choice: Choice) {
    const inspection = this.inspection();
    if (inspection?.lifecycle === undefined) return undefined;
    return reviewLifecycleRules({
      ...this.#guideInput(choice),
      bucketRules: inspection.lifecycle,
      ...(inspection.versioning === undefined ? {} : { versioned: inspection.versioning !== "off" }),
    });
  }

  /**
   * The folders that hold backups, or are to: those of the databases protected, and those of the databases no longer
   * protected as long as something is left there, or until a round read them.
   */
  #folders(own: Choice["own"]): readonly DatabaseRetention[] {
    const holding = new Set(
      chainsByDatabase(this.#chains)
        .filter(({ chains }) => holdsBackups(chains, this.#gone))
        .map(pathOf),
    );
    const abandoned = this.#abandoned();
    const folders = new Map<string, DatabaseFolder>();
    const add = (agent: AgentId, database: DatabaseId, kept: boolean) => {
      const folder = { agent, database };
      if (kept || !this.#verified || holding.has(pathOf(folder))) folders.set(pathOf(folder), folder);
    };
    for (const row of this.#registered()) add(row.agent, row.database, !abandoned(row.agent, row.database));
    for (const { agent, database } of [...this.#chains, ...own.values()]) add(agent, database, false);
    return [...folders.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([path, folder]) => {
        const keepDays = own.get(path)?.keepDays;
        return { ...folder, ...(keepDays === undefined ? {} : { keep: keepDays * DAY }) };
      });
  }

  /** The databases Pitrus protects or protected. */
  #registered() {
    return this.database
      .select({
        id: protectedDatabases.id,
        agentId: protectedDatabases.agentId,
        engine: protectedDatabases.engine,
        version: protectedDatabases.version,
      })
      .from(protectedDatabases)
      .all()
      .map((row) => ({
        agent: agentId(row.agentId),
        database: databaseId(row.id),
        incrementalBackups: this.#incrementalBackups(row.engine, row.version),
      }));
  }

  /** Whether an engine takes incremental backups at a version: no, for one Pitrus lacks, which counts the most. */
  #incrementalBackups(name: string, version: string | undefined): boolean {
    const engine = this.ports.engine(name);
    return (
      version !== undefined && engine?.supports(version) === true && engine.capabilities(version).incrementalBackups
    );
  }

  /**
   * The rules to set in the bucket for the settings as they are: those that expire old backups, or, when Pitrus deletes
   * them, those that delete the versions its deletions leave (docs/adr/0063).
   */
  guide(): readonly BucketRule[] {
    const choice = this.#choice() ?? { mode: "lifecycle_rules", keepDays: 30, prefix: "pitrus", own: new Map() };
    return choice.mode === "pitrus_deletes"
      ? deletedVersionsGuide(`${choice.prefix}/`)
      : lifecycleGuide(this.#guideInput(choice));
  }

  // --- The delay ----------------------------------------------------------------------------------------------------

  /** What the delay depends on, beside the kept duration: the bucket as last read, and the engine of the database. */
  #erasureContext(incrementalBackups: boolean): ErasureContext {
    const { versioning, objectLockDays } = this.inspection() ?? {};
    return {
      schedule: AGENT_SCHEDULE,
      incrementalBackups,
      ...(versioning === undefined ? {} : { versioned: versioning !== "off" }),
      ...(objectLockDays === undefined ? {} : { objectLockDays }),
    };
  }

  /**
   * What makes the delay of a kept duration once the rules guided are in the bucket. With Pitrus deleting, which marks
   * no object, only a rule without a tag deletes the versions left; it counts as set until the rules are read.
   */
  #marginsFor(mode: ErasingMode, incrementalBackups: boolean): ErasureMargins | null {
    const context = this.#erasureContext(incrementalBackups);
    if (mode === "lifecycle_rules") return erasureMargins("lifecycle-rules", context) ?? null;
    return erasureMargins("pitrus", context, this.#deletedVersionsKept()) ?? null;
  }

  /** The days a version Pitrus's deletions leave stays, as the rules were read: null for ever, undefined unread. */
  #deletedVersionsKept(): number | null | undefined {
    const storage = this.settings.storage();
    const rules = this.inspection()?.lifecycle;
    if (storage === undefined || rules === undefined) return undefined;
    const untagged = rules.filter((rule) => Object.keys(rule.tags).length === 0);
    return folderExpiry(untagged, `${storage.prefix}/`).versionDays ?? null;
  }

  /**
   * What the choice of a kept duration rests on for a database about to be protected: the general one, the one of its
   * own it last had, and its margins at the version read from its image, if one was.
   */
  offered(platformRef: string, engine: string, version: string | null): OfferedRetention {
    const storage = this.settings.storage();
    const mode = storage?.retention ?? "lifecycle_rules";
    return {
      mode,
      keepDays: storage?.keepDays ?? null,
      ownKeepDays: lastOwnKeepDays(this.database, platformRef),
      margins:
        mode === "keep_everything"
          ? null
          : this.#marginsFor(mode, this.#incrementalBackups(engine, version ?? undefined)),
    };
  }

  /** The delay as the bucket stands, of a database, or of those no rule names; null when some of it never goes. */
  #erasedAfter(choice: Choice, keepDays: number, incrementalBackups: boolean, folder?: DatabaseFolder): number | null {
    if (choice.mode === "keep_everything") return null;
    const rules = this.inspection()?.lifecycle;
    if (choice.mode === "lifecycle_rules" && rules !== undefined) {
      const expiry = folderExpiry(rules, `${choice.prefix}/`, folder);
      return bucketErasureDays(expiry, this.#erasureContext(incrementalBackups)) ?? null;
    }
    const margins = this.#marginsFor(choice.mode, incrementalBackups);
    return margins === null ? null : erasedAfterDays(keepDays, margins);
  }

  /** The last check of the key and of the bucket's settings, of the place and the key set now. */
  inspection(): (StorageInspection & { readonly failed?: boolean }) | undefined {
    const stored = this.#storedInspection();
    return stored === undefined ? undefined : toInspection(stored);
  }

  #storedInspection(): StoredInspection | undefined {
    const storage = this.settings.storage();
    const stored = this.#read("storage_inspection", inspectionSchema.optional(), undefined);
    if (storage === undefined || stored?.of !== checkedPlace(storage)) return undefined;
    return stored;
  }

  /** Why the history is unprotected against erasure, which every page warns of; undefined without a storage. */
  exposure(): HistoryExposure | undefined {
    const mode = this.settings.storage()?.retention;
    if (mode === undefined) return undefined;
    return historyExposure(this.policyKind(mode), this.inspection());
  }

  /** Whether the history is unprotected against erasure, which every page warns of. */
  historyUnprotected(): boolean {
    return this.exposure() !== undefined;
  }

  policyKind(mode: RetentionMode): RetentionPolicy["kind"] {
    return mode === "pitrus_deletes" ? "pitrus" : mode === "lifecycle_rules" ? "lifecycle-rules" : "none";
  }

  /** What the screens show. */
  status(): RetentionStatus {
    const choice = this.#choice();
    const state = this.#read("retention_state", stateSchema, {});
    const since = this.deletingSince();
    const inspection = this.inspection();
    const problems = choice === undefined ? undefined : this.#problems(choice);
    const exposure = this.exposure();
    const abandoned = this.#abandoned();
    const registered = this.#registered();
    const following = registered.filter(
      ({ agent, database }) =>
        !abandoned(agent, database) && choice?.own.get(pathOf({ agent, database }))?.keepDays === undefined,
    );
    // The slowest of the databases that follow the general duration; any database at all, before there is one.
    const incremental = following.length > 0 && following.every((database) => database.incrementalBackups);
    return {
      mode: choice?.mode,
      keepDays: choice?.keepDays,
      historyUnprotected: exposure !== undefined,
      ...(exposure === undefined ? {} : { exposure }),
      ...(inspection === undefined ? {} : { inspection }),
      ...(problems === undefined ? {} : { problems }),
      margins: {
        lifecycle_rules: this.#marginsFor("lifecycle_rules", incremental),
        pitrus_deletes: this.#marginsFor("pitrus_deletes", incremental),
      },
      erasedAfterDays: choice === undefined ? null : this.#erasedAfter(choice, choice.keepDays, incremental),
      databases:
        choice === undefined
          ? []
          : registered.map(({ agent, database, incrementalBackups }) => {
              const folder = { agent, database };
              const own = choice.own.get(pathOf(folder))?.keepDays;
              const keepDays = keptDuration(choice.keepDays, own);
              return {
                ...folder,
                ownKeepDays: own ?? null,
                keepDays: choice.mode === "keep_everything" ? null : keepDays,
                erasedAfterDays: this.#erasedAfter(choice, keepDays, incrementalBackups, folder),
                margins: choice.mode === "keep_everything" ? null : this.#marginsFor(choice.mode, incrementalBackups),
              };
            }),
      ...(choice?.mode === "pitrus_deletes" && since !== undefined
        ? { deletingFrom: new Date(since.getTime() + RETENTION_GRACE) }
        : {}),
      ...(state.lastRunAt === undefined ? {} : { lastRunAt: new Date(state.lastRunAt) }),
      ...(state.failure === undefined ? {} : { failure: state.failure }),
      blocked: choice?.mode === "pitrus_deletes" ? this.#blocked : [],
    };
  }

  /**
   * What is wrong with what the bucket deletes; undefined when nothing tells, its rules not read or nothing deleted.
   * With Pitrus deleting, only the databases with a kept duration of their own are told: that a bucket keeps the
   * versions Pitrus's deletions leave is what the person chose there, but for them it breaks what they set.
   */
  #problems(choice: Choice): readonly RetentionProblem[] | undefined {
    if (choice.mode === "keep_everything") return undefined;
    if (choice.mode === "lifecycle_rules") {
      const review = this.#review(choice);
      return review === undefined ? undefined : [...review.problems, ...this.#late];
    }
    const own = this.#keptForLess(choice);
    if (own.length === 0 || this.#deletedVersionsKept() !== null || this.inspection()?.versioning === "off") {
      return undefined;
    }
    return own.map(({ agent, database }) => ({ kind: "versions-kept", folder: { agent, database } }));
  }

  /** The databases that hold backups, or are to, and are kept for less than the others. */
  #keptForLess(choice: Choice): readonly (DatabaseFolder & { readonly keepDays: number })[] {
    return this.#folders(choice.own).flatMap(({ agent, database, keep }) =>
      keep === undefined || keep >= choice.keepDays * DAY ? [] : [{ agent, database, keepDays: keep / DAY }],
    );
  }

  /**
   * The databases to alert on: those whose backups the bucket has not kept as their own duration says for longer than
   * {@link MISMATCH_ALERTS_AFTER}, its rules missing, longer or shorter, or Pitrus's deletions stopped; and those that
   * still have backups older than rules long right allow. From this round's chains and the last check of the bucket.
   */
  mismatched(report: RepositoryReport, unusable: ReadonlySet<string>): readonly DatabaseFolder[] {
    this.#learn(report, unusable);
    this.#late = [];
    this.#mismatched = false;
    const choice = this.#choice();
    const now = this.clock.now();
    const before = this.#read("retention_watch", watchSchema, {});
    const next: z.infer<typeof watchSchema> = {};
    const alerted: DatabaseFolder[] = [];
    const late: (RetentionProblem & { readonly kind: "kept-past" })[] = [];
    if (choice !== undefined && choice.mode !== "keep_everything") {
      const problems = this.#problems(choice) ?? [];
      const stopped = this.#read("retention_state", stateSchema, {}).failure !== undefined;
      const byPath = new Map(chainsByDatabase(this.#chains).map((group) => [pathOf(group), group.chains]));
      for (const { agent, database, keepDays } of this.#keptForLess(choice)) {
        const folder = { agent, database };
        const path = pathOf(folder);
        const mine = (given: DatabaseFolder | undefined) => given !== undefined && pathOf(given) === path;
        const followed =
          !problems.some((problem) => "folder" in problem && mine(problem.folder)) &&
          !(choice.mode === "pitrus_deletes" && (stopped || this.#blocked.some(mine)));
        const asked = `${choice.mode}/${String(keepDays)}`;
        const known = before[path];
        const since = known?.asked === asked && known.followed === followed ? known.since : now.toISOString();
        next[path] = { asked, followed, since };
        const lasted = now.getTime() - new Date(since).getTime();
        if (!followed) {
          this.#mismatched = true;
          if (lasted >= MISMATCH_ALERTS_AFTER) alerted.push(folder);
        } else if (choice.mode === "lifecycle_rules" && lasted >= LATE_DELETION_DAYS * DAY) {
          const days = lifecycleDays({ keep: keepDays * DAY, fullEvery: AGENT_SCHEDULE.fullEvery });
          // The bucket acts at the first midnight in UTC after the days of a rule: a day later at most.
          const age = (days + 1 + LATE_DELETION_DAYS) * DAY;
          const objects = keptPastAge(byPath.get(path) ?? [], age, { now, gone: this.#gone }).length;
          if (objects > 0) {
            late.push({ kind: "kept-past", folder, objects });
            alerted.push(folder);
          }
        }
      }
    }
    this.#late = late;
    if (JSON.stringify(next) !== JSON.stringify(before)) this.#write("retention_watch", next);
    return alerted;
  }

  /**
   * The rules that explain an absence: those in force when they are the retention, and those the bucket held before,
   * which deleted objects a longer rule, or another retention, does not explain (docs/adr/0063). Only rules read count
   * as held: those of the guide, which stand in until then, may never have been set.
   */
  #explainingRules(): readonly LifecycleRule[] {
    const storage = this.settings.storage();
    const choice = this.#choice();
    if (storage === undefined || choice === undefined) return [];
    const of = [storage.endpoint, storage.region, storage.bucket, storage.prefix].join("\n");
    const stored = this.#read("retention_rules", rulesSchema.optional(), undefined);
    const history =
      stored?.of === of
        ? {
            current: stored.current as readonly LifecycleRule[],
            past: stored.past.map((rule) => ({ ...rule, until: new Date(rule.until) })) as readonly LifecycleRule[],
          }
        : undefined;
    const read = choice.mode === "lifecycle_rules" ? this.#review(choice)?.rules : [];
    if (read === undefined)
      return [...this.#guidedRules(choice), ...(history?.current ?? []), ...(history?.past ?? [])];
    const next = followRules(history, read, this.clock.now());
    const value = { of, current: next.current, past: next.past.map((rule) => ({ ...rule, until: rule.until })) };
    if (JSON.stringify(value) !== JSON.stringify(stored)) this.#write("retention_rules", value);
    return [...next.current, ...next.past];
  }

  /** Since when the retention is the one established: see SettingsService.deletingSince. */
  deletingSince(): Date | undefined {
    return this.settings.deletingSince();
  }

  /**
   * What a round tells of the absences it found: the keys the retention explains, and the chains Pitrus deletes or
   * deleted, which the round's kept progress forgets. The absences of the chains Pitrus recorded are explained by the
   * record (docs/adr/0035); those the bucket's rules may have expired, from the chains the previous round verified and
   * those this one read, whose indexes still list the objects gone: from the first round after a start too.
   */
  explain(report: RepositoryReport): { explained: ReadonlySet<string>; deleted: ReadonlySet<string> } {
    const records = this.#deleted();
    // A chain Pitrus deleted is forgotten once its agent's state, read by this round, no longer names it: the agent
    // noticed. A round that could not read the state forgets nothing.
    const read = new Set(report.agents.filter((agent) => agent.state !== undefined).map((agent) => agent.agent));
    const named = new Set(
      report.agents.flatMap((agent) =>
        (agent.state?.databases ?? []).flatMap((database) =>
          database.chains.map((chain) =>
            chainPath({ agent: agent.agent, database: database.database, chain: chain.chain }),
          ),
        ),
      ),
    );
    // A chain recorded but intact, its first object (its full backup) still there by this round's verification, lost
    // nothing: a deletion that failed or stopped before it. Its record goes, so that the retention of the settings now
    // decides it again, a change shows it, and the absence of one of its objects alerts again.
    const readChains = new Set(report.agents.flatMap((agent) => agent.chains.map((chain) => chainPath(chain))));
    const missing = new Set(report.issues.filter((issue) => issue.kind === "missing-object").map((issue) => issue.key));
    const intact = (path: string, record: DeletionRecord) =>
      !record.done && readChains.has(path) && record.keys[0] !== undefined && !missing.has(record.keys[0]);
    const kept = Object.fromEntries(
      Object.entries(records).filter(
        ([path, record]) =>
          !intact(path, record) && (!record.done || !read.has(agentId(record.agent)) || named.has(path)),
      ),
    );
    if (Object.keys(kept).length !== Object.keys(records).length) this.#write("retention_deleted", kept);
    const recorded = Object.entries(records).filter(([path, record]) => !intact(path, record));
    const explained = explainAbsences({
      issues: report.issues,
      chains: [...this.#chains, ...report.agents.flatMap((agent) => agent.chains)],
      rules: this.#explainingRules(),
      engine: (name) => this.ports.engine(name),
      now: this.clock.now(),
      deleted: new Map(recorded.map(([path, record]) => [path, record.keys])),
    });
    return { explained, deleted: new Set(recorded.map(([path]) => path)) };
  }

  /**
   * After a round: keeps what it verified, then checks the key and the bucket once a day, and again at the next round
   * after a check that failed, then deletes what the retention lets go when Pitrus deletes and a run is due. A chain
   * Pitrus recorded counts no more in what it computes: cut short, its index would read like an open chain. Never two
   * runs at once.
   */
  async afterRound(report: RepositoryReport, unusable: ReadonlySet<string>, access: StorageAccess): Promise<void> {
    const chains = this.#learn(report, unusable);
    const retention = repositoryRetention({
      chains,
      unusable,
      policy: this.#policies(this.#choice()),
      engine: (name) => this.ports.engine(name),
      now: this.clock.now(),
      abandoned: this.#abandoned(),
    });
    this.#blocked = retention.blocked;
    const inspection = this.inspection();
    if (
      inspection === undefined ||
      inspection.failed === true ||
      this.clock.now().getTime() - inspection.checkedAt.getTime() >=
        (this.#mismatched ? INSPECTION_WHILE_MISMATCHED : INSPECTION_EVERY)
    ) {
      await this.inspect(access).catch(() => undefined);
    }
    if (!this.#runDue()) return;
    this.#running ??= this.#run(retention.deletions, access).finally(() => {
      this.#running = undefined;
    });
    await this.#running;
  }

  /** What a round verified, all of it at once: a preview may come between two rounds. Gives the chains not deleted. */
  #learn(report: RepositoryReport, unusable: ReadonlySet<string>): readonly ChainIndex[] {
    this.#chains = report.agents.flatMap((agent) => agent.chains);
    this.#gone = new Set(report.issues.filter((issue) => issue.kind === "missing-object").map((issue) => issue.key));
    this.#unusable = unusable;
    this.#verified = true;
    const records = this.#deleted();
    const chains = this.#chains.filter((chain) => records[chainPath(chain)] === undefined);
    this.#engineMissing = chainsByDatabase(chains).some(({ chains: given }) =>
      given.some((chain) => this.ports.engine(chain.engine.name) === undefined),
    );
    return chains;
  }

  #runDue(): boolean {
    const storage = this.settings.storage();
    if (storage?.retention !== "pitrus_deletes") return false;
    const now = this.clock.now().getTime();
    const since = this.deletingSince();
    if (since === undefined || now - since.getTime() < RETENTION_GRACE) return false;
    const last = this.#read("retention_state", stateSchema, {}).lastRunAt;
    return last === undefined || now - new Date(last).getTime() >= RETENTION_EVERY || now < new Date(last).getTime();
  }

  /**
   * Deletes the chains an earlier run began to delete (a chain recorded but intact lost its record at the round, see
   * `explain`), then those the retention lets go now. Each chain is recorded
   * with its keys before its first object goes, so that a run cut short resumes; each key is deleted whether or not
   * it is still there. The settings are read again before each chain: once Pitrus no longer deletes, or the settings
   * changed, the run stops (nothing is deleted as an effect of a change of settings). A database whose own kept duration
   * changed is left alone for 24 hours, and as soon as it changes.
   */
  async #run(deletions: ReturnType<typeof repositoryRetention>["deletions"], access: StorageAccess): Promise<void> {
    const now = this.clock.now();
    const state: RetentionState = { lastRunAt: now.toISOString() };
    if (this.inspection()?.deletes === false) {
      this.#write("retention_state", { ...state, failure: "refused" });
      return;
    }
    const since = this.deletingSince()?.getTime();
    const established = () =>
      this.settings.storage()?.retention === "pitrus_deletes" && this.deletingSince()?.getTime() === since;
    const begun = Object.entries(this.#deleted())
      .filter(([, record]) => !record.done)
      .map(([path, record]) => ({ path, record }));
    const ownSince = (folder: DatabaseFolder) => ownRetentions(this.database).get(pathOf(folder))?.changedAt.getTime();
    const fresh = deletions.flatMap(({ agent, database, deletions: chains }) => {
      const changed = ownSince({ agent, database });
      if (changed !== undefined && now.getTime() - changed < RETENTION_GRACE) return [];
      return chains.map((chain) => ({
        path: chainPath({ agent, database, chain: chain.chain }),
        record: { agent, at: now.toISOString(), keys: [...chain.keys], done: false } satisfies DeletionRecord,
        unchanged: () => ownSince({ agent, database }) === changed,
      }));
    });
    const storage = this.ports.storage(access, this.outbound.rule);
    let count = 0;
    try {
      for (const { path, record } of begun) {
        if (!established()) break;
        // Only a chain already begun resumes: its full backup, deleted first, is gone from the bucket. A chain
        // recorded but intact keeps its record and loses nothing here; a round that reads its agent's state gives it
        // back to the retention of the settings of the moment (see `explain`).
        const first = record.keys[0];
        if (first !== undefined && (await storage.stat(first)) !== undefined) continue;
        for (const key of record.keys) await storage.delete(key);
        this.#record(path, { ...record, done: true });
        count += 1;
      }
      for (const { path, record, unchanged } of fresh) {
        if (!established()) break;
        if (!unchanged()) continue;
        this.#record(path, record);
        for (const key of record.keys) await storage.delete(key);
        this.#record(path, { ...record, done: true });
        count += 1;
      }
      this.#write("retention_state", { ...state, deletedChains: count });
      if (count > 0) this.#log.log(`Deleted ${String(count)} chains the retention lets go.`);
    } catch (error) {
      // A deletion refused comes as the port's AccessDeniedError; a look at an object refused, as the adapter's error.
      const refused =
        error instanceof AccessDeniedError ||
        (error instanceof S3StorageError && error.status === 403 && error.code === "AccessDenied");
      this.#write("retention_state", { ...state, deletedChains: count, failure: refused ? "refused" : "storage" });
      this.#log.warn(`The retention stopped (${refused ? "refused" : "storage"}) after ${String(count)} chains.`);
    }
  }

  #record(path: string, record: DeletionRecord): void {
    this.#write("retention_deleted", { ...this.#deleted(), [path]: record });
  }

  /**
   * Checks the key and the bucket's settings now, and keeps what it found. A check that fails keeps what the last one
   * of the same place and key found, marked failed: a failure never proves that the key may not delete.
   */
  async inspect(access?: StorageAccess): Promise<StorageInspection & { readonly failed?: boolean }> {
    const storage = access ?? this.settings.storageAccess();
    if (storage === undefined) throw new Error("No storage is set.");
    const now = this.clock.now();
    const of = checkedPlace(storage);
    let stored: StoredInspection;
    try {
      const { lifecycle, ...found } = await this.ports.inspect(storage, this.outbound.rule, now);
      stored = {
        ...found,
        ...(lifecycle === undefined ? {} : { lifecycle: lifecycle.map((rule) => ({ ...rule })) }),
        checkedAt: found.checkedAt.toISOString(),
        of,
      };
    } catch {
      const previous = this.#read("storage_inspection", inspectionSchema.optional(), undefined);
      const { failed: _failed, ...kept } = previous?.of === of ? previous : { of };
      stored = { ...kept, checkedAt: now.toISOString(), failed: true, of };
    }
    this.#write("storage_inspection", stored);
    return toInspection(stored);
  }

  /**
   * What changing the retention to the one given would delete beyond the established one, and the window it would
   * lose, database by database, from the chains the last round verified; and whether the change asks for the typed
   * confirmation, which the settings alone decide. With lifecycle rules, what the bucket deletes once the rules guided
   * for the change are set there.
   */
  preview(proposed: RetentionProposal): RetentionPreview {
    const storage = this.settings.storage();
    const confirmationNeeded = deletesMore(storage, proposed);
    const choice = this.#choice();
    if (storage === undefined || choice === undefined) return { confirmationNeeded, known: false, changes: [] };
    const next: Choice = {
      ...choice,
      mode: proposed.retention,
      keepDays: proposed.keepDays,
      prefix: proposed.prefix ?? storage.prefix,
    };
    const { known, changes } = this.#changes(choice, next);
    return { confirmationNeeded, known: known && samePlace(storage, proposed), changes };
  }

  /** The changes between two choices, by database; `known` when they are all there are. */
  #changes(
    choice: Choice,
    next: Choice,
    only?: DatabaseFolder,
  ): { readonly known: boolean; readonly changes: readonly RetentionChange[] } {
    const same =
      next.mode === choice.mode &&
      next.keepDays === choice.keepDays &&
      next.prefix === choice.prefix &&
      next.own === choice.own;
    const established = this.#policies(choice);
    const proposed = same
      ? established
      : this.#policies(next, next.mode === "lifecycle_rules" ? this.#guidedRules(next) : undefined);
    const records = this.#deleted();
    const abandonedOnes = this.#abandoned();
    const changes: RetentionChange[] = [];
    let known = this.#verified && !this.#engineMissing;
    for (const { agent, database, chains } of chainsByDatabase(
      this.#chains.filter((chain) => records[chainPath(chain)] === undefined),
    )) {
      if (only !== undefined && pathOf(only) !== pathOf({ agent, database })) continue;
      const newest = chains.reduce((latest, chain) => (chain.written > latest.written ? chain : latest));
      const engine = this.ports.engine(newest.engine.name);
      if (engine === undefined) {
        known = false;
        continue;
      }
      const abandoned = abandonedOnes(agent, database);
      const result = retentionDeletions(
        chains,
        { established: established(agent, database), proposed: proposed(agent, database) },
        { engine, now: this.clock.now(), unusable: this.#unusable, ...(abandoned ? { abandoned } : {}) },
      );
      if (result.added.length === 0 && result.lostWindow.length === 0) continue;
      // The name the screens show, which a rename changes; the chains keep the one they were written with.
      const databaseName = labelOf(this.database, database)?.name ?? newest.databaseName;
      changes.push({
        agent,
        database,
        ...(databaseName === undefined ? {} : { databaseName }),
        chains: result.added.length,
        lostWindow: result.lostWindow,
      });
    }
    return { known, changes };
  }

  /**
   * The names to type to confirm a change of the retention (docs/adr/0035, amended on 21/12/2026): none when it lets
   * Pitrus delete nothing more, or when no database would lose backups; the name of each database that would lose
   * some, as the screens show it; the path of the installation in the bucket when Pitrus cannot tell which databases
   * would, before a round verified the repository, at another place, or without the engine of a database.
   */
  confirmationNames(proposed: RetentionProposal): string[] {
    const storage = this.settings.storage();
    // Before any storage, nothing was written that Pitrus could delete.
    if (storage === undefined || !deletesMore(storage, proposed)) return [];
    const { known, changes } = this.preview(proposed);
    if (!known) {
      return [
        installationPath({ bucket: proposed.bucket ?? storage.bucket, prefix: proposed.prefix ?? storage.prefix }),
      ];
    }
    return changes.map((change) => change.databaseName ?? change.database);
  }

  // --- The kept duration of a database's own ------------------------------------------------------------------------

  /**
   * Refuses a kept duration that cannot be a database's own (docs/adr/0063): before the storage is set, when nothing
   * is ever deleted, or no shorter than the general one, which would then apply in its place.
   */
  checkOwn(keepDays: number | null): void {
    const storage = this.settings.storage();
    if (storage === undefined) throw new ApiError("storage_missing");
    if (keepDays === null) return;
    if (storage.retention === "keep_everything") throw new ApiError("own_retention_unused");
    if (keepDays >= storage.keepDays) throw new ApiError("own_retention_not_shorter");
  }

  #ownChange(change: OwnChange) {
    this.checkOwn(change.keepDays);
    const choice = this.#choice();
    const row = this.database
      .select()
      .from(protectedDatabases)
      .where(eq(protectedDatabases.id, change.databaseId))
      .get();
    if (choice === undefined) throw new ApiError("storage_missing");
    if (row === undefined) throw new ApiError("database_not_found");
    const folder = { agent: agentId(row.agentId), database: databaseId(row.id) };
    const own = new Map(choice.own);
    const before = own.get(pathOf(folder))?.keepDays;
    if (change.keepDays === null) own.delete(pathOf(folder));
    else own.set(pathOf(folder), { ...folder, keepDays: change.keepDays });
    return {
      row,
      changed: before !== (change.keepDays ?? undefined),
      shorter: keptDuration(choice.keepDays, change.keepDays ?? undefined) < keptDuration(choice.keepDays, before),
      mode: choice.mode,
      ...this.#changes(choice, { ...choice, own }, folder),
    };
  }

  /**
   * What giving a database a kept duration of its own, or none, would delete, or stop restoring, and the name to type:
   * its own, when Pitrus deletes, keeps it for less, and it would lose backups, or no round told yet whether it would.
   */
  previewOwn(change: OwnChange): RetentionPreview & { readonly names: readonly string[] } {
    const { row, shorter, mode, known, changes } = this.#ownChange(change);
    const confirmationNeeded = mode === "pitrus_deletes" && shorter;
    return {
      confirmationNeeded,
      known,
      changes,
      names: confirmationNeeded && (!known || changes.length > 0) ? [row.name] : [],
    };
  }

  /** Gives a database a kept duration of its own, or none. Pitrus deletes nothing of it in the 24 hours that follow. */
  setOwn(actor: Actor, change: OwnChange, namesConfirmed: boolean): void {
    const { row, changed } = this.#ownChange(change);
    if (!changed) return;
    this.database.transaction((tx) => {
      writeOwnRetention(
        tx,
        { agentId: row.agentId, databaseId: row.id, platformRef: row.platformRef, keepDays: change.keepDays },
        this.clock.now(),
      );
      this.audit.record("database_retention_changed", actor, {
        databaseId: row.id,
        name: row.name,
        keepDays: change.keepDays,
        ...(namesConfirmed ? { namesConfirmed: true } : {}),
      });
    });
  }

  /** The chains Pitrus deletes or deleted, by path. */
  #deleted(): Record<string, DeletionRecord> {
    return this.#read("retention_deleted", deletedSchema, {});
  }

  /**
   * Whether a database is abandoned: deactivated, or of an agent retired. The agents retired are those the monitoring
   * retired (`MonitoringService.retireAgent`), which also marks them retired in the registry.
   */
  #abandoned(): (agent: AgentId, database: DatabaseId) => boolean {
    const retired = new Set(this.#read("retired_agents", z.array(z.string()), []));
    const abandoned = new Set(
      this.database
        .select({ id: protectedDatabases.id, agentId: protectedDatabases.agentId })
        .from(protectedDatabases)
        .where(eq(protectedDatabases.state, "abandoned"))
        .all()
        .map((row) => `${row.agentId}/${row.id}`),
    );
    return (agent, database) => retired.has(agent) || abandoned.has(`${agent}/${database}`);
  }

  #read<T>(name: Name, schema: z.ZodType<T>, fallback: T): T {
    const row = this.database
      .select({ value: monitoring.value })
      .from(monitoring)
      .where(eq(monitoring.name, name))
      .get();
    if (row === undefined) return fallback;
    const parsed = schema.safeParse(row.value);
    return parsed.success ? parsed.data : fallback;
  }

  #write(name: Name, value: unknown): void {
    const updatedAt = this.clock.now().toISOString();
    this.database
      .insert(monitoring)
      .values({ name, value, updatedAt })
      .onConflictDoUpdate({ target: monitoring.name, set: { value, updatedAt } })
      .run();
  }
}

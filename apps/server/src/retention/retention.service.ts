import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  AccessDeniedError,
  type AgentId,
  agentId,
  type ChainIndex,
  chainPath,
  chainsByDatabase,
  type DatabaseId,
  explainAbsences,
  historyExposure,
  type HistoryExposure,
  lifecycleGuide,
  type LifecycleReview,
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

import { monitoring, protectedDatabases } from "../database/schema.js";
import { CLOCK, type Clock } from "../clock.js";
import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { MONITORING_PORTS, type MonitoringPorts } from "../monitoring/monitoring.ports.js";
import { OutboundAddresses } from "../outbound/outbound-addresses.js";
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

/** What the screens show of the retention. */
export interface RetentionStatus {
  readonly mode: RetentionMode | undefined;
  readonly keepDays: number | undefined;
  readonly historyUnprotected: boolean;
  /** Why the history is unprotected, when it is. */
  readonly exposure?: HistoryExposure;
  readonly inspection?: StorageInspection & { readonly failed?: boolean };
  /** The bucket's lifecycle rules read against the installation, with lifecycle rules chosen and the rules read. */
  readonly review?: LifecycleReview;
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
 * hours after the choice or the kept duration changed.
 */
@Injectable()
export class RetentionService {
  readonly #log = new Logger("Retention");
  /** The chains the last round verified, and the objects it refused: what the next computations start from. */
  #chains: readonly ChainIndex[] = [];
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
  ) {}

  /** The retention the settings establish, with the bucket's rules as last read when they choose lifecycle rules. */
  policy(): RetentionPolicy {
    const storage = this.settings.storage();
    if (storage === undefined) return { kind: "none" };
    return this.#policyOf(storage.retention, storage.keepDays, storage.prefix);
  }

  #policyOf(mode: RetentionMode, keepDays: number, prefix: string): RetentionPolicy {
    if (mode === "keep_everything") return { kind: "none" };
    if (mode === "pitrus_deletes") return { kind: "pitrus", keep: keepDays * DAY };
    // Rules not read yet: the bucket deletes what the guide makes it delete, as far as Pitrus knows.
    const review = this.#review(keepDays, prefix);
    const rules =
      review?.rules ??
      reviewLifecycleRules({ ...this.#guideInput(keepDays, prefix), bucketRules: this.#guide(keepDays, prefix) }).rules;
    return { kind: "lifecycle-rules", rules };
  }

  #guideInput(keepDays: number, prefix: string) {
    return { prefix: `${prefix}/`, keep: keepDays * DAY, fullEvery: AGENT_SCHEDULE.fullEvery };
  }

  #guide(keepDays: number, prefix: string) {
    return lifecycleGuide(this.#guideInput(keepDays, prefix));
  }

  #review(keepDays: number, prefix: string): LifecycleReview | undefined {
    const inspection = this.inspection();
    if (inspection?.lifecycle === undefined) return undefined;
    return reviewLifecycleRules({
      ...this.#guideInput(keepDays, prefix),
      bucketRules: inspection.lifecycle,
      ...(inspection.versioning === undefined ? {} : { versioned: inspection.versioning !== "off" }),
    });
  }

  /** The rules to set in the bucket for the settings as they are, or as given. */
  guide(keepDays?: number) {
    const storage = this.settings.storage();
    return this.#guide(keepDays ?? storage?.keepDays ?? 30, storage?.prefix ?? "pitrus");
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
    const storage = this.settings.storage();
    const state = this.#read("retention_state", stateSchema, {});
    const since = this.deletingSince();
    const inspection = this.inspection();
    const review =
      storage?.retention === "lifecycle_rules" ? this.#review(storage.keepDays, storage.prefix) : undefined;
    const exposure = this.exposure();
    return {
      mode: storage?.retention,
      keepDays: storage?.keepDays,
      historyUnprotected: exposure !== undefined,
      ...(exposure === undefined ? {} : { exposure }),
      ...(inspection === undefined ? {} : { inspection }),
      ...(review === undefined ? {} : { review }),
      ...(storage?.retention === "pitrus_deletes" && since !== undefined
        ? { deletingFrom: new Date(since.getTime() + RETENTION_GRACE) }
        : {}),
      ...(state.lastRunAt === undefined ? {} : { lastRunAt: new Date(state.lastRunAt) }),
      ...(state.failure === undefined ? {} : { failure: state.failure }),
      blocked: storage?.retention === "pitrus_deletes" ? this.#blocked : [],
    };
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
      policy: this.policy(),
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
    this.#chains = report.agents.flatMap((agent) => agent.chains);
    this.#unusable = unusable;
    this.#verified = true;
    const records = this.#deleted();
    const chains = this.#chains.filter((chain) => records[chainPath(chain)] === undefined);
    this.#engineMissing = chainsByDatabase(chains).some(({ chains: given }) =>
      given.some((chain) => this.ports.engine(chain.engine.name) === undefined),
    );
    const retention = repositoryRetention({
      chains,
      unusable,
      policy: this.policy(),
      engine: (name) => this.ports.engine(name),
      now: this.clock.now(),
      abandoned: this.#abandoned(),
    });
    this.#blocked = retention.blocked;
    const inspection = this.inspection();
    if (
      inspection === undefined ||
      inspection.failed === true ||
      this.clock.now().getTime() - inspection.checkedAt.getTime() >= INSPECTION_EVERY
    ) {
      await this.inspect(access).catch(() => undefined);
    }
    if (!this.#runDue()) return;
    this.#running ??= this.#run(retention.deletions, access).finally(() => {
      this.#running = undefined;
    });
    await this.#running;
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
   * changed, the run stops (nothing is deleted as an effect of a change of settings).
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
    const fresh = deletions.flatMap(({ agent, database, deletions: chains }) =>
      chains.map((chain) => ({
        path: chainPath({ agent, database, chain: chain.chain }),
        record: { agent, at: now.toISOString(), keys: [...chain.keys], done: false } satisfies DeletionRecord,
      })),
    );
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
      for (const { path, record } of fresh) {
        if (!established()) break;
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
   * confirmation, which the settings alone decide.
   */
  preview(proposed: RetentionProposal): RetentionPreview {
    const storage = this.settings.storage();
    const confirmationNeeded = deletesMore(storage, proposed);
    if (storage === undefined) return { confirmationNeeded, known: false, changes: [] };
    const established = this.policy();
    const next = this.#policyOf(proposed.retention, proposed.keepDays, proposed.prefix ?? storage.prefix);
    const records = this.#deleted();
    const changes: RetentionChange[] = [];
    let known = this.#verified && !this.#engineMissing && samePlace(storage, proposed);
    for (const { agent, database, chains } of chainsByDatabase(
      this.#chains.filter((chain) => records[chainPath(chain)] === undefined),
    )) {
      const newest = chains.reduce((latest, chain) => (chain.written > latest.written ? chain : latest));
      const engine = this.ports.engine(newest.engine.name);
      if (engine === undefined) {
        known = false;
        continue;
      }
      const abandoned = this.#abandoned()(agent, database);
      const result = retentionDeletions(
        chains,
        { established, proposed: next },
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
    return { confirmationNeeded, known, changes };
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

import { createReadStream, existsSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";

import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import {
  ageStreamEncryption,
  ALERT_REPEAT,
  alertRequest,
  deleteToolBackup,
  interfaceId,
  type InterfaceId,
  listToolBackups,
  newInterfaceId,
  type ObjectStorage,
  parsePublicKey,
  parseVerifyingKey,
  readInterfaceCertificate,
  RepositoryError,
  SigningKey,
  storedInterfaceRetirement,
  TOOL_BACKUP_RETRY,
  toolBackupDue,
  toolBackupFailure,
  type ToolBackupId,
  toolBackupKeys,
  type ToolBackupReason,
  type ToolBackupRecord,
  toolBackupsToDelete,
  toolBackupTime,
  TOOL_BACKUP_EVERY,
  type VerifyingKey,
  writeToolBackup,
} from "@pitrus/core";
import { S3StorageError } from "@pitrus/storage-s3";
import { and, desc, eq, gt, gte, inArray, lt, max, notInArray, or, sql } from "drizzle-orm";

import { type Actor, AuditLogService } from "../audit/audit-log.service.js";
import { CLOCK, type Clock } from "../clock.js";
import { CONFIG } from "../config.module.js";
import type { Config } from "../config.js";
import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { auditLog, masterKey, toolBackup, toolBackupJournal } from "../database/schema.js";
import { MONITORING_PORTS, type MonitoringPorts } from "../monitoring/monitoring.ports.js";
import { ApiError } from "../security/api-error.js";
import { OutboundAddresses } from "../outbound/outbound-addresses.js";
import { SettingsService } from "../settings/settings.service.js";
import { BEFORE_UPGRADE_FILE, latestMigration, privateFolder, removeLeftCopies, snapshot } from "./tool-data-file.js";

type Row = typeof toolBackup.$inferSelect;
export type ToolBackupFailure = NonNullable<Row["failure"]>;
/** Why an attempt ran: as the schedule says, before an upgrade, or on demand. */
export type ToolBackupAttemptReason = (typeof toolBackupJournal.$inferSelect)["reason"];

/** An attempt of the journal, as the overview shows it. Times in UTC. */
export interface ToolBackupAttempt {
  readonly at: string;
  readonly reason: ToolBackupAttemptReason;
  readonly outcome: "stored" | "failed";
  readonly failure: ToolBackupFailure | null;
  /** The size of the backup stored, in bytes. */
  readonly size: number | null;
}

/** How long a backup just stored may be missing from a listing before its entry goes: the listing may lag. */
const LISTING_GRACE = 3_600_000;

/**
 * The actions of the audit log that change nothing a restore brings back: they ask for no tool backup. Every other
 * action does, so that an action added later is backed up by default. A sign-in with a recovery code is not quiet: it
 * spends the code, which a restore would make valid again.
 */
export const QUIET_ACTIONS = [
  "setup_refused",
  "signed_in",
  "sign_in_failed",
  "signed_out",
  "keys_unlocked",
  "platform_key_handed_over",
  "platform_key_released",
  "update_started",
  "update_failed",
] as const;

/** What the overview shows of the tool backups. */
export interface ToolBackupStatus {
  /** What the backups wait for: the storage, the master key, the certificate of the interface key. */
  readonly missing: readonly ("storage" | "master-key" | "certificate")[];
  readonly interface: InterfaceId;
  readonly verifyingKey: string;
  readonly certified: boolean;
  readonly lastSuccessAt: string | null;
  readonly lastBackup: string | null;
  readonly lastAttemptAt: string | null;
  readonly failingSince: string | null;
  readonly failure: ToolBackupFailure | null;
  /** When the next backup is due, at the latest; null while the backups wait for something. */
  readonly nextAt: string | null;
  readonly running: boolean;
  /** A copy made before an upgrade waits to be stored. */
  readonly beforeUpgradePending: boolean;
  /** The size of the last backup stored, in bytes, as the journal keeps it. */
  readonly size: number | null;
}

/** What one attempt gave. */
export type ToolBackupOutcome =
  | { readonly status: "stored"; readonly backup: ToolBackupId }
  | { readonly status: "failed"; readonly failure: ToolBackupFailure }
  | { readonly status: "not-configured" };

function failureOf(error: unknown): ToolBackupFailure {
  if (error instanceof S3StorageError) return error.status === undefined ? "storage" : "refused";
  if (error instanceof RepositoryError) return "refused";
  return "other";
}

function date(text: string | null): Date | undefined {
  return text === null ? undefined : new Date(text);
}

/**
 * The backups of the tool data (docs/adr/0032): every minute, the server looks whether one is due (the first one, one a
 * day, one after a change, one kept before an upgrade, one that failed five minutes ago), makes it, signs it with the
 * interface key, deletes what retention lets go when Pitrus deletes, and alerts once backups have failed for fifteen
 * minutes. It never writes an error's message: it could name a key of the storage.
 */
@Injectable()
export class ToolBackupService implements OnApplicationBootstrap, OnApplicationShutdown {
  readonly #log = new Logger("ToolBackup");
  readonly #encryption = ageStreamEncryption;
  #running: Promise<ToolBackupOutcome> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #stopped = false;

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(AuditLogService) private readonly audit: AuditLogService,
    @Inject(MONITORING_PORTS) private readonly ports: MonitoringPorts,
    @Inject(OutboundAddresses) private readonly outbound: OutboundAddresses,
  ) {}

  onApplicationBootstrap(): void {
    const left = removeLeftCopies(this.#folder());
    if (left.length > 0) this.#log.warn(`Copies of the tool data left by a crash deleted: ${String(left.length)}.`);
    this.#row();
    if (this.config.toolBackupEvery > 0) this.#schedule(Math.min(this.config.toolBackupEvery, 10_000));
  }

  onApplicationShutdown(): void {
    this.#stopped = true;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
  }

  #schedule(delay: number): void {
    if (this.#stopped) return;
    this.#timer = setTimeout(() => {
      void this.look().finally(() => {
        this.#schedule(this.config.toolBackupEvery);
      });
    }, delay);
    this.#timer.unref();
  }

  /** The row of the tool backups, made with a new interface key the first time. */
  #row(): Row {
    const row = this.database.select().from(toolBackup).get();
    if (row !== undefined) return row;
    const key = SigningKey.generate();
    const made: Row = {
      id: 1,
      interfaceId: newInterfaceId(),
      signingKey: key.toText().reveal(),
      verifyingKey: key.verifyingKey,
      certificate: null,
      lastSuccessAt: null,
      lastBackup: null,
      coveredAuditId: null,
      lastAttemptAt: null,
      failingSince: null,
      failure: null,
      alertedAt: null,
      prunedAt: null,
      createdAt: this.clock.now().toISOString(),
    };
    this.database.insert(toolBackup).values(made).onConflictDoNothing().run();
    return this.database.select().from(toolBackup).get() ?? made;
  }

  #update(values: Partial<Row>): void {
    this.database.update(toolBackup).set(values).run();
  }

  #folder(): string {
    return privateFolder(this.config.databasePath);
  }

  #beforeUpgradePath(): string | undefined {
    const path = join(this.#folder(), BEFORE_UPGRADE_FILE);
    return existsSync(path) ? path : undefined;
  }

  /**
   * When the latest change that a restore must bring back, and that the last backup does not hold, was recorded. The
   * entries are told apart by their number, not their time: a change made in the same millisecond as a backup started
   * is held by it only if it came first.
   */
  #changedAt(row: Row): Date | undefined {
    const change = or(
      notInArray(auditLog.action, [...QUIET_ACTIONS]),
      and(eq(auditLog.action, "signed_in"), sql`json_extract(${auditLog.details}, '$.method') = 'recovery_code'`),
    );
    const found = this.database
      .select({ at: auditLog.at })
      .from(auditLog)
      .where(row.coveredAuditId === null ? change : and(change, gt(auditLog.id, row.coveredAuditId)))
      .orderBy(desc(auditLog.id))
      .limit(1)
      .get();
    return found === undefined ? undefined : new Date(found.at);
  }

  /** The number of the latest entry of the audit log. */
  #lastAuditId(): number | null {
    return (
      this.database
        .select({ id: max(auditLog.id) })
        .from(auditLog)
        .get()?.id ?? null
    );
  }

  #record(row: Row): ToolBackupRecord {
    const changedAt = this.#changedAt(row);
    const lastSuccess = date(row.lastSuccessAt);
    const lastAttempt = date(row.lastAttemptAt);
    const failingSince = date(row.failingSince);
    return {
      ...(lastSuccess === undefined ? {} : { lastSuccess }),
      ...(lastAttempt === undefined ? {} : { lastAttempt }),
      ...(failingSince === undefined ? {} : { failingSince }),
      ...(changedAt === undefined ? {} : { changedAt }),
    };
  }

  #missing(row: Row): ToolBackupStatus["missing"] {
    const master = this.database.select({ id: masterKey.id }).from(masterKey).get();
    return [
      ...(this.settings.storageAccess() === undefined ? ["storage" as const] : []),
      ...(master === undefined ? ["master-key" as const] : []),
      ...(row.certificate === null ? ["certificate" as const] : []),
    ];
  }

  /** What the overview shows. */
  status(): ToolBackupStatus {
    const row = this.#row();
    const missing = this.#missing(row);
    const record = this.#record(row);
    let nextAt: string | null = null;
    if (missing.length === 0) {
      const now = this.clock.now();
      const due = toolBackupDue(record, now);
      nextAt =
        due !== undefined || record.lastSuccess === undefined
          ? record.failingSince !== undefined && record.lastAttempt !== undefined
            ? new Date(Math.max(now.getTime(), record.lastAttempt.getTime() + TOOL_BACKUP_RETRY)).toISOString()
            : now.toISOString()
          : new Date(record.lastSuccess.getTime() + TOOL_BACKUP_EVERY).toISOString();
    }
    return {
      missing,
      interface: interfaceId(row.interfaceId),
      verifyingKey: row.verifyingKey,
      certified: row.certificate !== null,
      lastSuccessAt: row.lastSuccessAt,
      lastBackup: row.lastBackup,
      lastAttemptAt: row.lastAttemptAt,
      failingSince: row.failingSince,
      failure: row.failure,
      nextAt,
      running: this.#running !== undefined,
      beforeUpgradePending: this.#beforeUpgradePath() !== undefined,
      size: this.#lastSize(),
    };
  }

  /** The size of the last backup stored, of the journal. */
  #lastSize(): number | null {
    return (
      this.database
        .select({ size: toolBackupJournal.size })
        .from(toolBackupJournal)
        .where(eq(toolBackupJournal.outcome, "stored"))
        .orderBy(desc(toolBackupJournal.id))
        .limit(1)
        .get()?.size ?? null
    );
  }

  /** The attempts of the journal since a time, oldest first. */
  journal(since: Date): ToolBackupAttempt[] {
    return this.database
      .select({
        at: toolBackupJournal.at,
        reason: toolBackupJournal.reason,
        outcome: toolBackupJournal.outcome,
        failure: toolBackupJournal.failure,
        size: toolBackupJournal.size,
      })
      .from(toolBackupJournal)
      .where(gte(toolBackupJournal.at, since.toISOString()))
      .orderBy(toolBackupJournal.at, toolBackupJournal.id)
      .all();
  }

  #journal(
    row: Row,
    at: Date,
    reason: ToolBackupAttemptReason,
    outcome: { stored: ToolBackupId; size: number } | { failure: ToolBackupFailure },
  ): void {
    this.database
      .insert(toolBackupJournal)
      .values({
        at: at.toISOString(),
        interfaceId: row.interfaceId,
        reason,
        ...("stored" in outcome
          ? { outcome: "stored" as const, backup: outcome.stored, size: outcome.size }
          : { outcome: "failed" as const, failure: outcome.failure }),
      })
      .run();
  }

  /**
   * Forgets the entries of the backups the storage no longer holds, then the failures that no older backup kept
   * precedes: the journal tells what the backups kept went through, and nothing older. `present` lists the backups of
   * this interface that the storage holds; an entry younger than an hour stays, which a listing may not show yet.
   */
  #forgetGone(present: ReadonlySet<string>, now: Date): void {
    const own = this.#row().interfaceId;
    const stored = this.database
      .select({ id: toolBackupJournal.id, at: toolBackupJournal.at, backup: toolBackupJournal.backup })
      .from(toolBackupJournal)
      .where(and(eq(toolBackupJournal.interfaceId, own), eq(toolBackupJournal.outcome, "stored")))
      .all();
    const gone = stored.filter(
      (entry) =>
        entry.backup !== null &&
        !present.has(entry.backup) &&
        now.getTime() - new Date(entry.at).getTime() > LISTING_GRACE,
    );
    if (gone.length === 0) return;
    const goneIds = new Set(gone.map((entry) => entry.id));
    const kept = stored.filter((entry) => !goneIds.has(entry.id)).map((entry) => entry.at);
    // The failures before the oldest backup kept go; without any kept, those up to the newest gone.
    const cutoff = kept.length > 0 ? kept.reduce((a, b) => (a < b ? a : b)) : undefined;
    const newestGone = gone.map((entry) => entry.at).reduce((a, b) => (a > b ? a : b));
    this.database.transaction((transaction) => {
      transaction
        .delete(toolBackupJournal)
        .where(inArray(toolBackupJournal.id, [...goneIds]))
        .run();
      transaction
        .delete(toolBackupJournal)
        .where(
          and(
            eq(toolBackupJournal.outcome, "failed"),
            cutoff === undefined ? sql`${toolBackupJournal.at} <= ${newestGone}` : lt(toolBackupJournal.at, cutoff),
          ),
        )
        .run();
    });
  }

  /**
   * Takes the certificate of the interface key that a browser made with the certification key: only one signed by the
   * installation's certification key, for the current key and identifier.
   *
   * @throws {ApiError} `master_key_missing` without a master key; `certificate_refused` for any other certificate.
   */
  certify(actor: Actor, certificate: string): void {
    const master = this.database.select({ key: masterKey.certificationKey }).from(masterKey).get();
    if (master === undefined) throw new ApiError("master_key_missing");
    const row = this.#row();
    try {
      const read = readInterfaceCertificate(
        new TextEncoder().encode(certificate),
        parseVerifyingKey(master.key),
        interfaceId(row.interfaceId),
      );
      if (read.signingKey !== row.verifyingKey) throw new Error("Another key.");
    } catch {
      throw new ApiError("certificate_refused");
    }
    this.#update({
      certificate,
      ...(row.failure === "uncertified" ? { failure: null, failingSince: null, alertedAt: null } : {}),
    });
    this.audit.record("tool_backup_certified", actor, { interface: row.interfaceId });
  }

  /** Looks whether a backup is due and makes it, then alerts if backups have failed for too long. */
  async look(): Promise<void> {
    if (this.#running === undefined) {
      const row = this.#row();
      this.#awaitCertificate(row);
      if (this.#missing(row).length === 0) {
        const reason: ToolBackupReason | "before-upgrade" | undefined =
          this.#beforeUpgradePath() !== undefined && row.failingSince === null
            ? "before-upgrade"
            : toolBackupDue(this.#record(row), this.clock.now());
        if (reason !== undefined) await this.backUp(reason);
      }
    }
    await this.#alert();
  }

  /**
   * Counts a key left without a certificate, once the storage and the master key are set, as backups that fail: none
   * can be made, and the same alert says so after the same delay.
   */
  #awaitCertificate(row: Row): void {
    const missing = this.#missing(row);
    if (missing.length === 1 && missing[0] === "certificate") {
      if (row.failingSince === null) {
        this.#update({ failingSince: this.clock.now().toISOString(), failure: "uncertified" });
      }
    } else if (row.failure === "uncertified") {
      this.#update({ failingSince: null, failure: null, alertedAt: null });
    }
  }

  /**
   * Makes a backup now, or waits for the one being made. A copy kept before an upgrade goes first. Without a reason,
   * it is made on demand.
   */
  backUp(reason: ToolBackupAttemptReason = "demand"): Promise<ToolBackupOutcome> {
    this.#running ??= this.#backUp(reason).finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  async #backUp(asked: ToolBackupAttemptReason): Promise<ToolBackupOutcome> {
    const row = this.#row();
    const access = this.settings.storageAccess();
    const master = this.database.select().from(masterKey).get();
    if (access === undefined || master === undefined || row.certificate === null) {
      return { status: "not-configured" };
    }
    const started = this.clock.now();
    this.#update({ lastAttemptAt: started.toISOString() });
    const beforeUpgrade = this.#beforeUpgradePath();
    const reason = beforeUpgrade === undefined ? asked : "before-upgrade";
    let path: string | undefined;
    let covered: number | null = null;
    try {
      const storage = this.ports.storage(access, this.outbound.rule);
      const certificationKey = parseVerifyingKey(master.certificationKey);
      if (await this.#retired(storage, certificationKey, row)) {
        this.#journal(row, started, reason, { failure: "uncertified" });
        this.#rekey(row, started);
        return { status: "failed", failure: "uncertified" };
      }
      let created = started;
      let schema: string;
      if (beforeUpgrade === undefined) {
        // Read in the same turn as the copy: no entry can come between them.
        covered = this.#lastAuditId();
        path = snapshot(this.database.$client, this.#folder());
        schema = latestMigration(this.database.$client);
      } else {
        path = beforeUpgrade;
        created = new Date(Math.min(statSync(beforeUpgrade).mtime.getTime(), started.getTime()));
        const copy = new DatabaseSync(beforeUpgrade, { readOnly: true });
        try {
          schema = latestMigration(copy);
        } finally {
          copy.close();
        }
      }
      const manifest = await writeToolBackup({
        storage,
        encryption: this.#encryption,
        interface: interfaceId(row.interfaceId),
        signingKey: SigningKey.parse(row.signingKey),
        certificate: new TextEncoder().encode(row.certificate),
        certificationKey,
        masterKey: parsePublicKey(master.publicKey),
        created,
        schema,
        content: Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>,
      });
      if (beforeUpgrade === undefined) {
        this.#update({
          lastSuccessAt: started.toISOString(),
          lastBackup: manifest.backup,
          coveredAuditId: covered,
          failingSince: null,
          failure: null,
          alertedAt: null,
        });
      } else {
        // The tool data of now still needs its own backup: only the failure is over.
        rmSync(beforeUpgrade, { force: true });
        this.#update({ failingSince: null, failure: null, alertedAt: null });
      }
      this.#journal(row, started, reason, { stored: manifest.backup, size: manifest.data.size + manifest.key.size });
      this.#log.log(`Tool backup stored: ${manifest.backup}`);
      if (this.#pruneDue(access, started)) await this.#prune(access, master.certificationKey);
      else if (this.#lookDue(access, started)) await this.#lookForExpired(access, master.certificationKey);
      return { status: "stored", backup: manifest.backup };
    } catch (error) {
      const failure = failureOf(error);
      this.#update({ failure, failingSince: row.failingSince ?? started.toISOString() });
      this.#journal(row, started, reason, { failure });
      this.#log.warn(`A tool backup failed (${failure}, ${error instanceof Error ? error.name : "error"}).`);
      return { status: "failed", failure };
    } finally {
      if (path !== undefined && path !== beforeUpgrade) rmSync(path, { force: true });
    }
  }

  /**
   * Whether a restore elsewhere retired this interface. A retirement that does not verify is not one: the backup's own
   * check then refuses it, and the backups fail and alert, since a holder of the master key alone can retire.
   */
  async #retired(storage: ObjectStorage, certificationKey: VerifyingKey, row: Row): Promise<boolean> {
    try {
      return (await storedInterfaceRetirement(storage, certificationKey, interfaceId(row.interfaceId))) !== undefined;
    } catch (error) {
      if (error instanceof RepositoryError) return false;
      throw error;
    }
  }

  /**
   * Makes a new interface key for this server, once a restore elsewhere retired the one it had: every backup signed
   * with that one would be refused from now on. The new key has no certificate, so backups fail as `uncertified`, alert
   * after the same delay, and the overview offers to certify it with the master key: a server that a restore retired
   * by mistake comes back so, and one without the master key never does (docs/adr/0032).
   */
  #rekey(row: Row, now: Date): void {
    const key = SigningKey.generate();
    const made = newInterfaceId();
    this.#update({
      interfaceId: made,
      signingKey: key.toText().reveal(),
      verifyingKey: key.verifyingKey,
      certificate: null,
      failure: "uncertified",
      failingSince: row.failingSince ?? now.toISOString(),
    });
    this.audit.record(
      "tool_backup_rekeyed",
      { account: null, ipAddress: undefined },
      { retired: row.interfaceId, interface: made },
    );
    this.#log.warn("This interface was retired by a restore elsewhere: a new interface key waits for its certificate.");
  }

  /**
   * Whether retention runs after this backup: only when Pitrus deletes, once a day, with the day's first backup rather
   * than after each change, and never in the 24 hours after the mode became `pitrus_deletes`, so that changing the
   * mode deletes nothing at once (docs/adr/0012).
   */
  #pruneDue(access: NonNullable<ReturnType<SettingsService["storageAccess"]>>, now: Date): boolean {
    if (access.retention !== "pitrus_deletes") return false;
    const pruned = date(this.#row().prunedAt);
    if (pruned !== undefined && now.getTime() - pruned.getTime() < TOOL_BACKUP_EVERY && now >= pruned) return false;
    const since = this.settings.deletingSince();
    return since === undefined || now.getTime() - since.getTime() >= TOOL_BACKUP_EVERY;
  }

  /** Deletes what retention lets go: never a backup that does not verify, never the newest. */
  async #prune(access: NonNullable<ReturnType<SettingsService["storageAccess"]>>, certification: string) {
    try {
      const storage = this.ports.storage(access, this.outbound.rule);
      const listing = await listToolBackups(storage, parseVerifyingKey(certification));
      const now = this.clock.now();
      const deleted = toolBackupsToDelete(
        listing.backups.map((found) => ({ ...found.manifest })),
        now,
      );
      for (const backup of deleted) await deleteToolBackup(storage, backup);
      this.#update({ prunedAt: now.toISOString() });
      const own = this.#row().interfaceId;
      const removed = new Set(deleted.map((backup) => `${backup.interface}/${backup.backup}`));
      this.#forgetGone(
        new Set(
          listing.backups
            .filter((found) => found.manifest.interface === own && !removed.has(`${own}/${found.manifest.backup}`))
            .map((found) => found.manifest.backup as string),
        ),
        now,
      );
      for (const incomplete of listing.incomplete) {
        const keys = toolBackupKeys(incomplete.interface, incomplete.backup);
        const age = now.getTime() - toolBackupTime(incomplete.backup).getTime();
        if (incomplete.interface === own && age > 86_400_000) {
          await storage.delete(keys.key);
          await storage.delete(keys.data);
        }
      }
    } catch (error) {
      // The backup is stored: a deletion that fails is tried again after the next one.
      this.#log.warn(`Old tool backups could not be deleted (${error instanceof Error ? error.name : "error"}).`);
    }
  }

  /**
   * Whether to look at the storage for backups its rules expired, so that their entries leave the journal: when the
   * bucket deletes old backups, once a day, with the day's first backup.
   */
  #lookDue(access: NonNullable<ReturnType<SettingsService["storageAccess"]>>, now: Date): boolean {
    if (access.retention !== "lifecycle_rules") return false;
    const looked = date(this.#row().prunedAt);
    return looked === undefined || now.getTime() - looked.getTime() >= TOOL_BACKUP_EVERY || now < looked;
  }

  /** Lists the backups of this interface, and forgets in the journal those the bucket's rules expired. */
  async #lookForExpired(access: NonNullable<ReturnType<SettingsService["storageAccess"]>>, certification: string) {
    try {
      const listing = await listToolBackups(
        this.ports.storage(access, this.outbound.rule),
        parseVerifyingKey(certification),
      );
      const now = this.clock.now();
      this.#update({ prunedAt: now.toISOString() });
      const own = this.#row().interfaceId;
      this.#forgetGone(
        new Set(
          listing.backups
            .filter((found) => found.manifest.interface === own)
            .map((found) => found.manifest.backup as string),
        ),
        now,
      );
    } catch (error) {
      // The backup is stored: the journal is looked at again after the next one.
      this.#log.warn(`The tool backups could not be listed (${error instanceof Error ? error.name : "error"}).`);
    }
  }

  /** Alerts once backups have failed for fifteen minutes, then at most every six hours while they fail. */
  async #alert(): Promise<void> {
    const row = this.#row();
    const now = this.clock.now();
    const alert = toolBackupFailure(this.#record(row), now);
    if (alert === undefined) return;
    const last = date(row.alertedAt);
    if (last !== undefined && now.getTime() - last.getTime() < ALERT_REPEAT && now >= last) return;
    const channel = this.settings.alertAddress();
    if (channel === undefined) return;
    try {
      await this.ports.send(channel.url, alertRequest(alert, channel.format), this.outbound.rule);
      this.#update({ alertedAt: now.toISOString() });
      this.#log.log(`Alert sent: ${alert.kind}`);
    } catch (error) {
      this.#log.warn(`An alert could not be sent: ${alert.kind} (${error instanceof Error ? error.message : "error"})`);
    }
  }

  /**
   * Puts a new interface key in place of the one a restore brought back, with its certificate, and starts the
   * backups over (docs/adr/0032). Run inside the restore's transaction, on its client.
   */
  static replaceKey(client: DatabaseSync, key: NewInterfaceKey, certificate: string, now: Date): void {
    client.prepare("DELETE FROM tool_backup").run();
    // The journal told what the backups of the interface restored went through: this installation starts its own.
    client.prepare("DELETE FROM tool_backup_journal").run();
    client
      .prepare(
        "INSERT INTO tool_backup (id, interface_id, signing_key, verifying_key, certificate, created_at) VALUES (1, ?, ?, ?, ?, ?)",
      )
      .run(
        key.interface,
        key.signingKey.toText().reveal(),
        key.signingKey.verifyingKey,
        certificate,
        now.toISOString(),
      );
  }
}

/** The interface key a restore makes for the installation it restores. */
export interface NewInterfaceKey {
  readonly interface: InterfaceId;
  readonly signingKey: SigningKey;
}

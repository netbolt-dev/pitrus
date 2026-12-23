import { createWriteStream, rmSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { DatabaseSync } from "node:sqlite";

import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  ageStreamEncryption,
  type FoundToolBackup,
  interfaceId,
  type InterfaceId,
  listToolBackups,
  newInterfaceId,
  openToolBackup,
  parseVerifyingKey,
  PrivateKey,
  readInterfaceCertificate,
  readInterfaceRetirement,
  readToolBackupKey,
  RepositoryError,
  Secret,
  SigningKey,
  storeInterfaceRetirement,
  type ToolBackupId,
  toolBackupId,
  type VerifyingKey,
} from "@pitrus/core";

import { sameSecret } from "../accounts/accounts.service.js";
import { AuditLogService } from "../audit/audit-log.service.js";
import { CLOCK, type Clock } from "../clock.js";
import { CONFIG } from "../config.module.js";
import type { Config } from "../config.js";
import { openDatabase, type Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { accounts } from "../database/schema.js";
import { MONITORING_PORTS, type MonitoringPorts } from "../monitoring/monitoring.ports.js";
import { OutboundAddresses } from "../outbound/outbound-addresses.js";
import { ProceduresService } from "../procedures/procedures.service.js";
import { ApiError } from "../security/api-error.js";
import type { StorageAccess } from "../settings/settings.service.js";
import type { Storage } from "../settings/settings.js";
import { type NewInterfaceKey, ToolBackupService } from "./tool-backup.service.js";
import { appliedMigrations, knownMigrations, privateFolder } from "./tool-data-file.js";

/**
 * The storage as the restore takes it: in full, since nothing is set yet, but for who deletes old backups, which comes
 * back with the settings restored.
 */
export type RestoreStorage = Omit<Storage, "retention" | "keepDays">;

/** A tool backup as the browser sees it before choosing: its sealed key, which it opens with the master key. */
export interface RestorableBackup {
  readonly interface: InterfaceId;
  readonly backup: ToolBackupId;
  readonly created: string;
  readonly schema: string;
  /** Whether this version of Pitrus knows the schema of the backup; a later version made it otherwise. */
  readonly readable: boolean;
  /** The backup's private key sealed to the master key, an age file, base64. */
  readonly sealedKey: string;
}

/** What the server found in the storage, and the new interface key the browser certifies with the restore. */
export interface RestoreCandidates {
  readonly backups: readonly RestorableBackup[];
  /** How many objects under `interface/` did not verify: never used. */
  readonly refused: number;
  readonly newInterface: { readonly interface: InterfaceId; readonly verifyingKey: string };
}

/** The most recent backups offered, of the many retention keeps. */
const OFFERED = 40;

/** The tables the restore never copies: the migrations, which the file brings to this version of Pitrus itself. */
const NOT_COPIED = new Set(["__drizzle_migrations"]);

function access(storage: RestoreStorage): StorageAccess {
  // The restore only reads and lists: who deletes old backups plays no part.
  return {
    ...storage,
    retention: "keep_everything",
    keepDays: 30,
    secretAccessKey: Secret.of(storage.secretAccessKey),
  };
}

function verifying(text: string): VerifyingKey {
  try {
    return parseVerifyingKey(text);
  } catch {
    throw new ApiError("invalid_request");
  }
}

/** The tables of a tool data and their columns, but those the restore never copies. */
function layout(client: DatabaseSync, schema: string): Map<string, Set<string>> {
  const tables = client
    .prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
    .all()
    .map((row) => String(row.name))
    .filter((name) => !NOT_COPIED.has(name));
  return new Map(
    tables.map((table) => [
      table,
      new Set(
        client
          .prepare(`SELECT name FROM pragma_table_info(?, ?)`)
          .all(table, schema)
          .map((row) => String(row.name)),
      ),
    ]),
  );
}

function quoted(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/**
 * The restore of the tool data from a tool backup, on an installation that has no account yet (docs/adr/0032). The
 * browser holds the master key: it derives the certification key, opens the backup's key and certifies the new
 * interface key. The server verifies every document with the certification key it is given, decrypts the backup with
 * the backup's key, and replaces its tool data in one transaction.
 */
@Injectable()
export class RestoreService {
  readonly #log = new Logger("Restore");
  /** The interface key made for this installation by the last listing: the restore certifies it. */
  #pending: NewInterfaceKey | undefined;
  #restoring = false;

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(AuditLogService) private readonly audit: AuditLogService,
    @Inject(MONITORING_PORTS) private readonly ports: MonitoringPorts,
    @Inject(OutboundAddresses) private readonly outbound: OutboundAddresses,
    @Inject(ProceduresService) private readonly procedures: ProceduresService,
  ) {}

  /** Refuses unless the installation has no account yet and the setup token is the one configured. */
  #checkSetup(setupToken: string, ipAddress: string | undefined): void {
    if (this.database.select({ id: accounts.id }).from(accounts).limit(1).get() !== undefined) {
      throw new ApiError("setup_done");
    }
    if (this.config.setupToken === undefined) throw new ApiError("setup_token_missing");
    if (!sameSecret(setupToken, this.config.setupToken)) {
      this.audit.record("setup_refused", { account: null, ipAddress }, {});
      throw new ApiError("invalid_setup_token");
    }
  }

  async #list(storage: RestoreStorage, certificationKey: VerifyingKey) {
    try {
      // The address typed is checked as a saved one is, then each connection under the same rule (docs/adr/0028).
      await this.outbound.check(storage.endpoint);
      const repository = this.ports.storage(access(storage), this.outbound.rule);
      return { repository, listing: await listToolBackups(repository, certificationKey) };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      this.#log.warn(`The storage could not be read (${error instanceof Error ? error.name : "error"}).`);
      throw new ApiError("storage_unreachable");
    }
  }

  /** Lists the backups that verify with the certification key, newest first, with their sealed keys. */
  async candidates(
    setupToken: string,
    storage: RestoreStorage,
    certificationKey: string,
    ipAddress: string | undefined,
  ): Promise<RestoreCandidates> {
    this.#checkSetup(setupToken, ipAddress);
    const key = verifying(certificationKey);
    const { repository, listing } = await this.#list(storage, key);
    const known = new Set(knownMigrations());
    const backups: RestorableBackup[] = [];
    let refused = listing.issues.length;
    for (const found of listing.backups.slice(0, OFFERED)) {
      try {
        const sealed = await readToolBackupKey(repository, found.manifest);
        backups.push({
          interface: found.manifest.interface,
          backup: found.manifest.backup,
          created: found.manifest.created.toISOString(),
          schema: found.manifest.schema,
          readable: known.has(found.manifest.schema),
          sealedKey: Buffer.from(sealed).toString("base64"),
        });
      } catch (error) {
        if (!(error instanceof RepositoryError)) throw new ApiError("storage_unreachable");
        refused += 1;
      }
    }
    const signingKey = SigningKey.generate();
    this.#pending = { interface: newInterfaceId(), signingKey };
    return {
      backups,
      refused,
      newInterface: { interface: this.#pending.interface, verifyingKey: signingKey.verifyingKey },
    };
  }

  /**
   * Restores a backup: checks the certificate of the new interface key, downloads and decrypts the backup into the
   * private folder, refuses a backup of a later version of Pitrus or of another installation, then replaces the tool
   * data in one transaction, closing every session.
   */
  async restore(
    input: {
      readonly setupToken: string;
      readonly storage: RestoreStorage;
      readonly certificationKey: string;
      readonly interface: string;
      readonly backup: string;
      readonly backupKey: string;
      readonly certificate: string;
      /** The retirement of the backup's interface at the backup's time, signed by the certification key. */
      readonly retirement: string;
    },
    ipAddress: string | undefined,
  ): Promise<{ readonly backup: ToolBackupId; readonly created: string }> {
    this.#checkSetup(input.setupToken, ipAddress);
    if (this.#restoring) throw new ApiError("restore_not_prepared");
    const pending = this.#pending;
    if (pending === undefined) throw new ApiError("restore_not_prepared");
    const certificationKey = verifying(input.certificationKey);
    try {
      const certificate = readInterfaceCertificate(
        new TextEncoder().encode(input.certificate),
        certificationKey,
        pending.interface,
      );
      if (certificate.signingKey !== pending.signingKey.verifyingKey) throw new Error("Another key.");
    } catch {
      throw new ApiError("certificate_refused");
    }
    let backupKey: PrivateKey;
    let wanted: { interface: InterfaceId; backup: ToolBackupId };
    try {
      backupKey = PrivateKey.parse(input.backupKey);
      wanted = { interface: interfaceId(input.interface), backup: toolBackupId(input.backup) };
    } catch {
      throw new ApiError("invalid_request");
    }

    this.#restoring = true;
    const path = join(privateFolder(this.config.databasePath), `restore-${String(Date.now())}.sqlite`);
    try {
      const { repository, listing } = await this.#list(input.storage, certificationKey);
      const found: FoundToolBackup | undefined = listing.backups.find(
        (candidate) => candidate.manifest.interface === wanted.interface && candidate.manifest.backup === wanted.backup,
      );
      if (found === undefined) throw new ApiError("tool_backup_not_found");
      const retirement = new TextEncoder().encode(input.retirement);
      try {
        const read = readInterfaceRetirement(retirement, certificationKey, wanted.interface);
        if (read.retired.getTime() !== found.manifest.created.getTime()) throw new Error("Another time.");
      } catch {
        throw new ApiError("certificate_refused");
      }
      await this.#download(repository, found, backupKey, path);
      this.#check(path, input.certificationKey);
      // The interface of the backup is retired before anything changes here: its key may be in other hands, and no
      // backup it signs after this one is trusted any more (docs/adr/0032).
      await storeInterfaceRetirement(repository, retirement, certificationKey, wanted.interface).catch(
        (error: unknown) => {
          this.#log.warn(`The interface could not be retired (${error instanceof Error ? error.name : "error"}).`);
          throw new ApiError("storage_unreachable");
        },
      );
      this.#replace(path, pending, input.certificate);
      this.#pending = undefined;
      // A backup taken during a procedure keeps it running, cleaning up or waiting for the person, and no run of this
      // server goes on with it: interrupted, as at a start, the screens offer to resume it or to clean it up.
      this.procedures.interruptLeftOver();
      const created = found.manifest.created.toISOString();
      this.audit.record("tool_restored", { account: null, ipAddress }, { backup: found.manifest.backup, created });
      this.#log.log(`Tool data restored from the tool backup ${found.manifest.backup}.`);
      return { backup: found.manifest.backup, created };
    } finally {
      this.#restoring = false;
      for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(`${path}${suffix}`, { force: true });
    }
  }

  /** Writes the backup's data to the file, decrypted; the file is used only once the stream ended without an error. */
  async #download(
    repository: ReturnType<MonitoringPorts["storage"]>,
    found: FoundToolBackup,
    backupKey: PrivateKey,
    path: string,
  ): Promise<void> {
    try {
      const plaintext = await openToolBackup(repository, ageStreamEncryption, found.manifest, backupKey);
      const file = Writable.toWeb(createWriteStream(path, { mode: 0o600 })) as WritableStream<Uint8Array>;
      await plaintext.pipeTo(file);
    } catch (error) {
      rmSync(path, { force: true });
      this.#log.warn(`The tool backup could not be read (${error instanceof Error ? error.name : "error"}).`);
      throw new ApiError("tool_backup_refused");
    }
  }

  /**
   * Opens the restored file: refuses one made by a later version of Pitrus, before changing it, or one of another
   * installation; brings an older one to this version's schema.
   */
  #check(path: string, certificationKey: string): void {
    let client: DatabaseSync;
    try {
      client = new DatabaseSync(path);
    } catch {
      throw new ApiError("tool_backup_refused");
    }
    try {
      const known = new Set(knownMigrations());
      let applied: string[];
      try {
        applied = appliedMigrations(client);
      } catch {
        throw new ApiError("tool_backup_refused");
      }
      if (applied.length === 0) throw new ApiError("tool_backup_refused");
      if (applied.some((name) => !known.has(name))) throw new ApiError("tool_backup_newer");
    } finally {
      client.close();
    }
    let migrated: Database;
    try {
      migrated = openDatabase(path);
    } catch {
      throw new ApiError("tool_backup_refused");
    }
    try {
      // Every table and column of this version must be there once migrated: the replacement copies them all.
      const expected = layout(this.database.$client, "main");
      const found = layout(migrated.$client, "main");
      for (const [table, columns] of expected) {
        const present = found.get(table);
        if (present === undefined || [...columns].some((column) => !present.has(column))) {
          throw new ApiError("tool_backup_refused");
        }
      }
      let master: { key?: unknown } | undefined;
      try {
        master = migrated.$client.prepare("SELECT certification_key AS key FROM master_key").get();
      } catch {
        throw new ApiError("tool_backup_refused");
      }
      if (master?.key !== certificationKey) throw new ApiError("tool_backup_foreign");
    } finally {
      migrated.$client.close();
    }
  }

  /**
   * Replaces every table of the tool data with the restored file's, in one transaction: sessions and ceremonies are
   * dropped, and the new interface key takes the place of the one the backup brought.
   */
  #replace(path: string, key: NewInterfaceKey, certificate: string): void {
    const client = this.database.$client;
    const tables = [...layout(client, "main").keys()];
    const auditColumns = [...(layout(client, "main").get("audit_log") ?? [])].filter((column) => column !== "id");
    client.prepare("ATTACH DATABASE ? AS restored").run(path);
    try {
      client.exec("BEGIN IMMEDIATE");
      try {
        client.exec("PRAGMA defer_foreign_keys = ON");
        if (client.prepare("SELECT 1 FROM main.accounts LIMIT 1").get() !== undefined) {
          throw new ApiError("setup_done");
        }
        // What this installation recorded before the restore, the refused setup tokens among it, stays in its log,
        // after the entries of the backup.
        const own = auditColumns.map(quoted).join(", ");
        client.exec(`CREATE TEMP TABLE own_audit AS SELECT ${own} FROM main.audit_log ORDER BY id`);
        for (const table of tables) client.exec(`DELETE FROM main.${quoted(table)}`);
        for (const table of tables) {
          const columns = client
            .prepare(`SELECT name FROM pragma_table_info(?, 'main')`)
            .all(table)
            .map((row) => quoted(String(row.name)))
            .join(", ");
          client.exec(
            `INSERT INTO main.${quoted(table)} (${columns}) SELECT ${columns} FROM restored.${quoted(table)}`,
          );
        }
        client.exec(`INSERT INTO main.audit_log (${own}) SELECT ${own} FROM temp.own_audit`);
        client.exec("DROP TABLE temp.own_audit");
        client.exec("DELETE FROM main.sessions");
        client.exec("DELETE FROM main.ceremonies");
        ToolBackupService.replaceKey(client, key, certificate, this.clock.now());
        client.exec("COMMIT");
      } catch (error) {
        client.exec("ROLLBACK");
        client.exec("DROP TABLE IF EXISTS temp.own_audit");
        if (error instanceof ApiError) throw error;
        // The checks before let through no backup this version cannot copy: an error here is refused all the same.
        this.#log.warn(`The tool data could not be replaced (${error instanceof Error ? error.name : "error"}).`);
        throw new ApiError("tool_backup_refused");
      }
    } finally {
      client.prepare("DETACH DATABASE restored").run();
    }
  }
}

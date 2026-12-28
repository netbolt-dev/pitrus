// The engine seam for PostgreSQL 15 to 19 (docs/adr/0006-engine-seam.md, docs/adr/0013-postgresql-engine.md).

import { rm } from "node:fs/promises";

import type {
  Activation,
  ActivationRequest,
  Backup,
  BackupBounds,
  BackupKind,
  CopyBackCheck,
  CopyBackExpectation,
  DatabaseAccess,
  Engine,
  EngineCapabilities,
  JobTask,
  NoteTask,
  LogCapture,
  LogPosition,
  CopyContext,
  RenderedSettings,
  RestorePlan,
  RestoreRequest,
  SettingsChannel,
  StartupSetting,
  WorkingSettingsReport,
} from "@pitrus/core";

import { takeBackup } from "./backup.js";
import { copyBackCheckTask, copyBackMarksClearedTasks, copyBackTasks, readCopyBackCheck } from "./copy-back.js";
import { DEFAULT_COMMIT_MARGIN_MS, segmentPiece, spoolFolder, startCapture } from "./capture.js";
import { libpqEnvironment } from "./connection.js";
import { comparePositions, positionsContinue } from "./positions.js";
import {
  activationFiles,
  activationSettings,
  checkRoleName,
  DEFAULT_HBA_PATH,
  DEFAULT_MAX_SLOT_WAL_KEEP_SIZE,
  DEFAULT_SLOT,
  renderSettings,
} from "./settings.js";
import {
  activationTasks,
  activationNoteTasks,
  checkSettingsTask,
  checkVersionTask,
  restorePlan,
  restoreSummaryTask,
  waitUntilReadyTask,
} from "./tasks.js";
import { readSlot } from "./slot.js";
import { restoredStartup, workingStartup } from "./startup.js";
import { localTools, runToText, ToolError, type ToolRunner } from "./tools.js";
import { capabilitiesOf, familyOf, supportedMajor, supportsVersion } from "./versions.js";
import { readWorkingSettings, workingSettingsTask } from "./working.js";

/** The engine's neutral name, recorded with each chain. */
export const ENGINE_NAME = "postgresql";

/** The name the screens show the engine by, followed by a database's version: "PostgreSQL 17". */
export const ENGINE_DISPLAY_NAME = "PostgreSQL";

/** What the PostgreSQL engine is made with. Only the agent's effects (capture, backups) need a spool folder. */
export interface PostgresEngineOptions {
  /** The folder of the agent's volume where captures keep segments until they are given, and backups their basis. */
  readonly spoolPath?: string;
  /** How the agent runs the client tools of PostgreSQL 19. Default: as its own children, found in the PATH. */
  readonly tools?: ToolRunner;
  /** The replication slot of the agent. Default: `pitrus`. */
  readonly slot?: string;
  /** Where activation mounts the access rule. Default: `/etc/pitrus/pg_hba.conf`. */
  readonly hbaPath?: string;
  /** How much log a database keeps for the agent at most (`max_slot_wal_keep_size`). Default: `2GB`. */
  readonly maxSlotWalKeepSize?: string;
  /** How a backup checkpoints: `spread`, the default, spares the database a burst of writes; `fast` starts at once. */
  readonly checkpoint?: "fast" | "spread";
  /** The gzip level of backups, from 1 to 9. Default: 1, which compresses about as fast as the agent encrypts. */
  readonly compressionLevel?: number;
  /** How often a capture reads its spool folder. Default: 1 second. */
  readonly pollIntervalMs?: number;
  /** How often, at most, a capture gives the current segment again as it grows. Default: 10 seconds. */
  readonly partialIntervalMs?: number;
  /** How often a capture reads the server's clock and log position, for the time of changes. Default: 5 seconds. */
  readonly probeIntervalMs?: number;
  /**
   * How often, at most, a capture gives the current segment again when only the time of its changes moved, as on a
   * quiet database. Default: 1 minute.
   */
  readonly refreshIntervalMs?: number;
  /**
   * What a capture takes off the server's clock for the time of changes: the longest a commit may take between
   * reading its time and reserving its place in the log (docs/adr/0013-postgresql-engine.md). Default: 10 seconds.
   */
  readonly commitMarginMs?: number;
  /** How long a restore waits for the restored database to replay the log and open. Default: 24 hours. */
  readonly recoveryWaitSeconds?: number;
}

/** The engine seam for PostgreSQL 15 to 19. */
export class PostgresEngine implements Engine {
  readonly name = ENGINE_NAME;
  readonly #spoolPath: string | undefined;
  readonly #tools: ToolRunner;
  readonly #slot: string;
  readonly #hbaPath: string;
  readonly #maxSlotWalKeepSize: string;
  readonly #checkpoint: "fast" | "spread";
  readonly #compressionLevel: number;
  readonly #pollIntervalMs: number;
  readonly #partialIntervalMs: number;
  readonly #probeIntervalMs: number;
  readonly #refreshIntervalMs: number;
  readonly #commitMarginMs: number;
  readonly #recoveryWaitSeconds: number;

  constructor(options: PostgresEngineOptions = {}) {
    this.#spoolPath = options.spoolPath;
    this.#tools = options.tools ?? localTools();
    this.#slot = checkRoleName(options.slot ?? DEFAULT_SLOT);
    this.#hbaPath = options.hbaPath ?? DEFAULT_HBA_PATH;
    this.#maxSlotWalKeepSize = options.maxSlotWalKeepSize ?? DEFAULT_MAX_SLOT_WAL_KEEP_SIZE;
    this.#checkpoint = options.checkpoint ?? "spread";
    this.#compressionLevel = options.compressionLevel ?? 1;
    this.#pollIntervalMs = options.pollIntervalMs ?? 1000;
    this.#partialIntervalMs = options.partialIntervalMs ?? 10_000;
    this.#probeIntervalMs = options.probeIntervalMs ?? 5000;
    this.#refreshIntervalMs = options.refreshIntervalMs ?? 60_000;
    this.#commitMarginMs = options.commitMarginMs ?? DEFAULT_COMMIT_MARGIN_MS;
    this.#recoveryWaitSeconds = options.recoveryWaitSeconds ?? 86_400;
    if (!Number.isInteger(this.#compressionLevel) || this.#compressionLevel < 1 || this.#compressionLevel > 9) {
      throw new Error("The gzip level of backups is from 1 to 9.");
    }
  }

  /** The replication slot of the agent in every protected database. */
  get slot(): string {
    return this.#slot;
  }

  supports(version: string): boolean {
    return supportsVersion(version);
  }

  /**
   * The major version: a backup restores only on its major version, and the log changes format between two. A
   * pre-release (beta, release candidate, development version) is a family of its own.
   */
  versionFamily(version: string): string {
    return familyOf(version);
  }

  capabilities(version: string): EngineCapabilities {
    return capabilitiesOf(supportedMajor(version));
  }

  activation(request: ActivationRequest): Activation {
    const major = supportedMajor(request.version);
    return {
      settings: activationSettings(major, this.#hbaPath, this.#maxSlotWalKeepSize),
      files: activationFiles(request.replication.account, this.#hbaPath),
      tasks: activationTasks(request, this.#slot),
      notices: ["restart"],
    };
  }

  renderSettings(settings: readonly StartupSetting[], channel: SettingsChannel): RenderedSettings {
    return renderSettings(settings, channel);
  }

  checkSettings(database: DatabaseAccess, settings: readonly StartupSetting[]): JobTask {
    return checkSettingsTask(database, settings);
  }

  checkVersion(database: DatabaseAccess, version: string): JobTask {
    return checkVersionTask(database, version);
  }

  activationNotes(database: DatabaseAccess): readonly NoteTask[] {
    return activationNoteTasks(database);
  }

  restore(request: RestoreRequest): RestorePlan {
    return restorePlan(request, supportedMajor(request.version), this.#recoveryWaitSeconds);
  }

  restoredStartup(original: RenderedSettings, copy: CopyContext): RenderedSettings {
    return restoredStartup(original, copy);
  }

  copyBackCheck(restored: DatabaseAccess, original: DatabaseAccess, workPath: string): JobTask {
    return copyBackCheckTask(restored, original, workPath);
  }

  readCopyBackCheck(output: readonly string[]): CopyBackCheck {
    return readCopyBackCheck(output);
  }

  copyBack(restored: DatabaseAccess, original: DatabaseAccess, expected: CopyBackExpectation): readonly JobTask[] {
    return copyBackTasks(restored, original, expected);
  }

  copyBackMarksCleared(restoredHost: string, original: DatabaseAccess): readonly JobTask[] {
    return copyBackMarksClearedTasks(restoredHost, original);
  }

  restoreSummary(database: DatabaseAccess): JobTask {
    return restoreSummaryTask(database);
  }

  waitUntilReady(database: DatabaseAccess): JobTask {
    return waitUntilReadyTask(database);
  }

  compare(a: LogPosition, b: LogPosition): number {
    return comparePositions(a, b);
  }

  continues(end: LogPosition, start: LogPosition): boolean {
    return positionsContinue(end, start);
  }

  capture(database: DatabaseAccess, from?: LogPosition): LogCapture {
    if (this.#spoolPath === undefined) {
      throw new Error("A capture needs the engine's spool folder.");
    }
    return startCapture(database, from, {
      tools: this.#tools,
      spoolPath: this.#spoolPath,
      slot: this.#slot,
      pollIntervalMs: this.#pollIntervalMs,
      partialIntervalMs: this.#partialIntervalMs,
      probeIntervalMs: this.#probeIntervalMs,
      refreshIntervalMs: this.#refreshIntervalMs,
      commitMarginMs: this.#commitMarginMs,
    });
  }

  segmentPiece(content: Uint8Array, start: LogPosition, from: LogPosition): Promise<Uint8Array> {
    return segmentPiece(content, start, from);
  }

  backup(database: DatabaseAccess, kind: BackupKind, previous?: BackupBounds): Backup {
    return takeBackup(database, kind, previous, {
      tools: this.#tools,
      spoolPath: this.#spoolPath,
      checkpoint: this.#checkpoint,
      compressionLevel: this.#compressionLevel,
    });
  }

  /**
   * Whether the database answers. The database `postgres` is named, as the capture's readings name it: without a
   * name, libpq asks for the account's own database, which the access rule rejects, and the database writes a FATAL
   * line into its log at each call.
   */
  async ready(database: DatabaseAccess): Promise<boolean> {
    const running = this.#tools("pg_isready", ["-q", "-t", "5", "-d", "postgres"], libpqEnvironment(database));
    await running.stdout.cancel();
    const { code } = await running.exit;
    return code === 0;
  }

  /**
   * Drops the agent's slot, so that the database no longer holds log for it. Does nothing when the slot is gone.
   *
   * @throws If the slot is in use: the capture must be stopped first.
   */
  async release(database: DatabaseAccess): Promise<void> {
    const environment = libpqEnvironment(database);
    const replication = ["-X", "-q", "-At", "-d", "replication=true"];
    const slot = await runToText(
      this.#tools,
      "psql",
      [...replication, "-c", `READ_REPLICATION_SLOT ${this.#slot}`],
      environment,
    );
    if (slot.trim().split("|")[0] === "") {
      return;
    }
    try {
      await runToText(this.#tools, "psql", [...replication, "-c", `DROP_REPLICATION_SLOT ${this.#slot}`], environment);
    } catch (error) {
      throw error instanceof ToolError
        ? new Error(`The slot ${this.#slot} could not be dropped: ${error.stderr.trim()}`)
        : error;
    }
  }

  /** What the agent's slot holds, in bytes; undefined without a slot, or on a standby. */
  async retainedLog(database: DatabaseAccess): Promise<number | undefined> {
    return (await readSlot(this.#tools, database, this.#slot))?.retainedBytes;
  }

  /**
   * Drops the slot whose log the database dropped, and empties the database's spool folder, whose content the capture
   * gave before it failed: the next capture creates the slot again where the log is now.
   */
  async clearLostLog(database: DatabaseAccess): Promise<void> {
    await this.release(database);
    if (this.#spoolPath !== undefined) {
      await rm(spoolFolder(this.#spoolPath, database), { recursive: true, force: true });
    }
  }

  workingStartup(original: RenderedSettings): RenderedSettings {
    return workingStartup(original);
  }

  workingSettings(copy: DatabaseAccess, original: DatabaseAccess): JobTask {
    return workingSettingsTask(copy, original);
  }

  readWorkingSettings(output: readonly string[]): WorkingSettingsReport {
    return readWorkingSettings(output);
  }
}

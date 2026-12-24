import { Body, Controller, Get, HttpCode, Inject, Post, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { StorageInspection, TimeRange } from "@pitrus/core";
import { accessPolicy, lifecycleConfiguration } from "@pitrus/storage-s3";
import { ne } from "drizzle-orm";
import { z } from "zod";

import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { agents } from "../database/schema.js";
import { WithoutConfirmation } from "../keys/confirmations.js";
import { labelOf } from "../registry/labels.js";
import { ApiError } from "../security/api-error.js";
import { SignedInGuard } from "../security/signed-in.guard.js";
import { parse } from "../security/validation.js";
import { RETENTION_MODES } from "../settings/settings.js";
import { SettingsService } from "../settings/settings.service.js";
import { RetentionService, type RetentionStatus } from "./retention.service.js";

const proposal = z.strictObject({
  retention: z.enum(RETENTION_MODES),
  keepDays: z.number().int().min(1).max(3650),
  // The place, when the change saves another one with the retention.
  endpoint: z.string().max(2048).optional(),
  region: z.string().max(200).optional(),
  pathStyle: z.boolean().optional(),
  bucket: z.string().max(200).optional(),
  prefix: z.string().max(1024).optional(),
});

function iso(date: Date | undefined): string | null {
  return date === undefined ? null : date.toISOString();
}

function ranges(window: readonly TimeRange[]) {
  return window.map((range) => ({ start: range.start.toISOString(), end: range.end.toISOString() }));
}

function inspectionView(inspection: (StorageInspection & { readonly failed?: boolean }) | undefined) {
  if (inspection === undefined) return null;
  return {
    checkedAt: inspection.checkedAt.toISOString(),
    failed: inspection.failed === true,
    deletes: inspection.deletes ?? null,
    erases: inspection.erases ?? null,
    versioning: inspection.versioning ?? null,
    objectLockDays: inspection.objectLockDays === undefined ? null : inspection.objectLockDays,
    lifecycleRead: inspection.lifecycle !== undefined,
    lifecycleRules: inspection.lifecycle?.length ?? 0,
  };
}

function statusView(status: RetentionStatus) {
  return {
    mode: status.mode ?? null,
    keepDays: status.keepDays ?? null,
    historyUnprotected: status.historyUnprotected,
    exposure: status.exposure ?? null,
    inspection: inspectionView(status.inspection),
    problems: status.review?.problems ?? null,
    deletingFrom: iso(status.deletingFrom),
    lastRunAt: iso(status.lastRunAt),
    failure: status.failure ?? null,
    blocked: status.blocked.map((block) => ({ agent: block.agent, database: block.database, chains: block.chains })),
  };
}

/**
 * The retention as the screens show it (docs/adr/0035): what the last check of the key and of the bucket found, what
 * blocks or stopped the deletions, the documents to set the bucket's rules and the keys' rights at the provider, a
 * check on demand, and what a change of the retention would delete.
 */
@Controller("api/retention")
@UseGuards(SignedInGuard)
export class RetentionController {
  constructor(
    @Inject(RetentionService) private readonly retention: RetentionService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(DATABASE) private readonly database: Database,
  ) {}

  @Get()
  read() {
    const storage = this.settings.storage();
    const status = statusView(this.retention.status());
    if (storage === undefined) return { ...status, guide: null };
    const prefix = `${storage.prefix}/`;
    const deletes = storage.retention === "pitrus_deletes";
    const tags = storage.retention === "lifecycle_rules";
    const installed = this.database
      .select({ id: agents.id })
      .from(agents)
      .where(ne(agents.state, "retired"))
      .all()
      .map((row) => row.id)
      .sort();
    return {
      ...status,
      guide: {
        lifecycleConfiguration: lifecycleConfiguration(this.retention.guide()),
        interfacePolicy: accessPolicy({
          bucket: storage.bucket,
          prefix,
          holder: { kind: "interface" },
          deletes,
          tags: false,
        }),
        agentPolicies: installed.map((agent) => ({
          agent,
          policy: accessPolicy({ bucket: storage.bucket, prefix, holder: { kind: "agent", agent }, deletes, tags }),
        })),
      },
    };
  }

  /** Checks the key and the bucket's settings now. A few times a minute at most. */
  @Post("check")
  @WithoutConfirmation("checks what the storage's key may do, by deleting a key that holds no object")
  @HttpCode(200)
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  async check() {
    if (this.settings.storage() === undefined) throw new ApiError("storage_missing");
    await this.retention.inspect();
    return this.read();
  }

  /** What changing the retention as given would delete beyond the established one, or stop restoring. */
  @Post("preview")
  @WithoutConfirmation("computes what a change would delete: it changes nothing")
  @HttpCode(200)
  preview(@Body() body: unknown) {
    const proposed = parse(proposal, body);
    const { known, changes } = this.retention.preview(proposed);
    return {
      // The names to type, each one (docs/adr/0035, amended on 21/12/2026): none when nothing is to confirm.
      confirmation: this.retention.confirmationNames(proposed),
      known,
      databases: changes.map((change) => {
        const label = labelOf(this.database, change.database);
        return {
          agent: change.agent,
          database: change.database,
          databaseName: change.databaseName ?? null,
          databasePlace: label?.place ?? [],
          databaseHost: label?.host ?? null,
          chains: change.chains,
          lostWindow: ranges(change.lostWindow),
        };
      }),
    };
  }
}

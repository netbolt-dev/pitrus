// What a setting is tried with before it is saved (docs/adr/0057): the storage by a small object written and read
// back, the platform's key by a first call, the alert channel by a message. Each refusal names what to correct, and
// none repeats a key, an address or the answer it came from.

import { randomBytes } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";
import {
  type AlertFormat,
  alertTrialRequest,
  type ObjectStorage,
  readObjectBytes,
  type Secret,
  STORAGE_TRIAL_KEY,
} from "@pitrus/core";
import { S3StorageError } from "@pitrus/storage-s3";

import { CLOCK, type Clock } from "../clock.js";
import { MONITORING_PORTS, type MonitoringPorts } from "../monitoring/monitoring.ports.js";
import { OutboundAddresses } from "../outbound/outbound-addresses.js";
import { platformKeyRefused, platformRateLimited, PROCEDURE_PORTS, type ProcedurePorts } from "../procedures/ports.js";
import { ApiError } from "../security/api-error.js";
import type { StorageAccess } from "./settings.js";

/** The answers of a storage reached in another region than the bucket's. */
const REGION_CODES = new Set([
  "AuthorizationHeaderMalformed",
  "IllegalLocationConstraintException",
  "PermanentRedirect",
  "TemporaryRedirect",
]);
/** Its answers when the key is allowed, but not there: some give the same for a bucket that does not exist. */
const ACCESS_CODES = new Set(["AccessDenied", "AllAccessDisabled"]);

/** What to correct, from the answer of a storage that refused the write or the reading back. */
function storageRefusal(error: unknown, phase: "write" | "read"): ApiError {
  const { status, code } = error instanceof S3StorageError ? error : { status: undefined, code: undefined };
  if (status !== undefined) {
    if (REGION_CODES.has(code ?? "") || (status >= 300 && status < 400)) {
      return new ApiError("storage_region_refused", { field: "region" });
    }
    if (code === "NoSuchBucket") return new ApiError("storage_bucket_refused", { field: "bucket" });
    if (phase === "read") return new ApiError("storage_read_refused", { field: "secretAccessKey" });
    if (ACCESS_CODES.has(code ?? "")) return new ApiError("storage_bucket_refused", { field: "bucket" });
    if (status === 401 || status === 403) return new ApiError("storage_key_refused", { field: "secretAccessKey" });
  }
  return new ApiError("storage_address_refused", { field: "endpoint" });
}

@Injectable()
export class SettingsTrials {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(OutboundAddresses) private readonly outbound: OutboundAddresses,
    @Inject(MONITORING_PORTS) private readonly monitoring: MonitoringPorts,
    @Inject(PROCEDURE_PORTS) private readonly procedures: ProcedurePorts,
  ) {}

  /**
   * Writes a small object in the installation's folder and reads it back. The object stays: a key that may only write
   * cannot delete it, and the next trial replaces it.
   *
   * @throws {ApiError} `storage_address_refused`, `storage_region_refused`, `storage_bucket_refused`,
   *   `storage_key_refused` or `storage_read_refused`, with the field to correct.
   */
  async storage(access: StorageAccess): Promise<void> {
    const written = Buffer.from(`pitrus storage trial ${randomBytes(16).toString("hex")}\n`, "utf8");
    let storage: ObjectStorage;
    try {
      storage = this.monitoring.storage(access, this.outbound.rule, "trial");
      await storage.put(STORAGE_TRIAL_KEY, new Uint8Array(written));
    } catch (error) {
      throw storageRefusal(error, "write");
    }
    let read: Uint8Array | undefined;
    try {
      read = await readObjectBytes(storage, STORAGE_TRIAL_KEY, written.length);
    } catch (error) {
      throw storageRefusal(error, "read");
    }
    if (read === undefined || !written.equals(read)) {
      throw new ApiError("storage_read_refused", { field: "secretAccessKey" });
    }
  }

  /**
   * Calls the platform once with the key.
   *
   * @throws {ApiError} `platform_address_refused` or `platform_key_refused`, with the field to correct.
   */
  async platform(panelUrl: string, key: Secret): Promise<void> {
    try {
      await this.procedures.platform(panelUrl, this.outbound.rule, "trial").open(key).release();
    } catch (error) {
      if (platformRateLimited(error)) throw new ApiError("platform_rate_limited");
      throw platformKeyRefused(error)
        ? new ApiError("platform_key_refused", { field: "key" })
        : new ApiError("platform_address_refused", { field: "panelUrl" });
    }
  }

  /**
   * Sends the message that shows an alert would arrive.
   *
   * @throws {ApiError} `alert_not_sent`.
   */
  async alert(url: Secret, format: AlertFormat): Promise<void> {
    try {
      await this.monitoring.send(url, alertTrialRequest(format, this.clock.now()), this.outbound.rule);
    } catch {
      throw new ApiError("alert_not_sent", { field: "url" });
    }
  }
}

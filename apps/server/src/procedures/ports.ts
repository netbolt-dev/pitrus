import { type Engine, type ObjectStorage, type OutboundRule, type Platform, Secret } from "@pitrus/core";
import { PostgresEngine } from "@pitrus/engine-postgres";
import { DokployError, DokployKeyRefused, DokployPlatform } from "@pitrus/platform-dokploy";
import { S3ObjectStorage } from "@pitrus/storage-s3";

import type { StorageAccess } from "../settings/settings.js";

/**
 * The adapters the procedures go through (docs/adr/0016): the platform, the engine and the repository's storage,
 * each reached under the rule of the outbound addresses (docs/adr/0028). Tests give fakes.
 */
export interface ProcedurePorts {
  /**
   * The platform at its panel's address; without one, in manual mode, it only writes instructions. `patience`: `trial`
   * while a person waits to know whether the address and the key work.
   */
  platform(panelUrl: string | null, rule: OutboundRule, patience?: Patience): Platform;
  readonly engine: Engine;
  /** The repository, in the installation's folder of the bucket. */
  storage(access: StorageAccess, rule: OutboundRule): ObjectStorage;
}

/** How long a port insists: as long as a procedure needs, or as a person who waits for a form does. */
export type Patience = "procedure" | "trial";

/** How long each call of a trial may take. */
export const TRIAL_TIMEOUT_MS = 10_000;

export const PROCEDURE_PORTS = Symbol("PROCEDURE_PORTS");

/** An address no request reaches: the platform in manual mode writes instructions, and calls nothing. */
const NO_PANEL = "https://panel.invalid";

/**
 * Dokploy, PostgreSQL and an S3 bucket: the adapters of v1. `creationLock`, for the development tools only, is the
 * folder of the lock of the creations the trials share (docs/adr/0014).
 */
export function productionPorts(creationLock?: string): ProcedurePorts {
  return {
    platform: (panelUrl, rule, patience) =>
      new DokployPlatform({
        url: panelUrl ?? NO_PANEL,
        outboundRule: rule,
        ...(patience === "trial"
          ? { callTimeoutMs: TRIAL_TIMEOUT_MS, retries: { attempts: 1, firstDelayMs: 0 }, log: () => undefined }
          : {}),
        ...(creationLock === undefined ? {} : { creationLock }),
      }),
    engine: new PostgresEngine(),
    storage: (access, rule) =>
      new S3ObjectStorage({
        endpoint: access.endpoint,
        region: access.region,
        bucket: access.bucket,
        prefix: repositoryPrefix(access.prefix),
        accessKey: Secret.of(access.accessKeyId),
        secretKey: access.secretAccessKey,
        pathStyle: access.pathStyle,
        outboundRule: rule,
      }),
  };
}

/**
 * Whether the platform refused a call because the key reached its limit of requests: a key of Dokploy may be created
 * with one, and a procedure makes more calls than it allows. The person is told to use a key without a limit.
 */
export function platformRateLimited(error: unknown): boolean {
  return error instanceof DokployError && error.status === 429;
}

/** Whether the platform refused the key itself: wrong, expired or deleted. */
export function platformKeyRefused(error: unknown): boolean {
  return error instanceof DokployKeyRefused;
}

/** The folder of the installation in the bucket, as the storage and the agents take it: ending with `/`. */
export function repositoryPrefix(prefix: string): string {
  return `${prefix}/`;
}

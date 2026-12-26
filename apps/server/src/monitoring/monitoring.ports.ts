// What the monitoring reaches outside the server: the storage of the repository, the alert channel, and the engines
// that read the chains. Real by default; the tests give fakes (createApp's `monitoring` option).

import {
  type AlertRequest,
  type Engine,
  type ObjectStorage,
  type OutboundRule,
  Secret,
  type StorageInspection,
} from "@pitrus/core";
import { ENGINE_NAME, PostgresEngine } from "@pitrus/engine-postgres";
import { S3ObjectStorage } from "@pitrus/storage-s3";

import { guardedFetch } from "../outbound/guarded-fetch.js";
import { type Patience, TRIAL_TIMEOUT_MS } from "../procedures/ports.js";
import type { StorageAccess } from "../settings/settings.js";

export interface MonitoringPorts {
  /**
   * The repository in the storage the settings name, reached where the rule of outbound addresses allows. `patience`:
   * `trial` while a person waits to know whether the storage they gave works.
   */
  storage(access: StorageAccess, rule: OutboundRule, patience?: Patience): ObjectStorage;
  /**
   * Checks what the storage's key may do and reads the bucket's settings where it may (docs/adr/0035). Its error, of
   * the storage itself, names no secret.
   */
  inspect(access: StorageAccess, rule: OutboundRule, now: Date): Promise<StorageInspection>;
  /** Posts an alert to the channel's address, where the rule allows. Its error never repeats the address. */
  send(url: Secret, request: AlertRequest, rule: OutboundRule): Promise<void>;
  /** The engine of a chain, by the neutral name its index records. */
  engine(name: string): Engine | undefined;
}

export const MONITORING_PORTS = Symbol("MonitoringPorts");

const REQUEST_TIMEOUT_MS = 15_000;

/** Posts to an address that is a secret, following no redirection and waiting fifteen seconds at most: no error repeats it. */
export async function postAlert(
  url: Secret,
  request: AlertRequest,
  fetcher: typeof fetch = fetch,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<void> {
  let response: Response;
  try {
    response = await fetcher(url.reveal(), {
      method: "POST",
      headers: { "content-type": request.contentType },
      body: request.body,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error("The alert did not reach the channel's address.");
  }
  await response.body?.cancel();
  if (!response.ok) {
    throw new Error(`The channel's address answered the alert with the status ${String(response.status)}.`);
  }
}

/**
 * Posts an alert where the rule of outbound addresses allows (docs/adr/0028): an address refused as written, or a name
 * that resolves to a refused address when the connection opens, does not receive it. No error names the address.
 */
export async function sendAlert(url: Secret, request: AlertRequest, rule: OutboundRule): Promise<void> {
  let fetcher: typeof fetch;
  try {
    fetcher = guardedFetch(url.reveal(), rule);
  } catch {
    throw new Error("The channel's address is one that Pitrus never calls.");
  }
  await postAlert(url, request, fetcher);
}

/** The ports of a deployed server. */
export function defaultMonitoringPorts(): MonitoringPorts {
  const engines: Readonly<Record<string, Engine>> = { [ENGINE_NAME]: new PostgresEngine() };
  const s3 = (access: StorageAccess, rule: OutboundRule, patience?: Patience) =>
    new S3ObjectStorage({
      ...(patience === "trial" ? { requestTimeoutMs: TRIAL_TIMEOUT_MS, retries: 1 } : {}),
      outboundRule: rule,
      endpoint: access.endpoint,
      region: access.region,
      bucket: access.bucket,
      // The installation's prefix is a folder of the bucket, written without its last slash (settings.ts).
      prefix: `${access.prefix}/`,
      accessKey: Secret.of(access.accessKeyId),
      secretKey: access.secretAccessKey,
      pathStyle: access.pathStyle,
    });
  return {
    storage: s3,
    inspect: (access, rule, now) => s3(access, rule).inspect(now),
    send: (url, request, rule) => sendAlert(url, request, rule),
    engine: (name) => engines[name],
  };
}

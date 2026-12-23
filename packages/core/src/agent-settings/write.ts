// The writer of an agent's settings (docs/adr/0017, docs/adr/0027): its environment variables, version 1 of the schema
// the agent reads (apps/agent/src/settings.ts, tested against this writer both ways). The same settings always give
// the same variables, in the same order, so that redeploying an agent whose settings did not change changes nothing.

import type { BackupSchedule } from "../backup/schedule.js";
import type { PublicKey } from "../encryption/keys.js";
import type { AgentId, DatabaseId } from "../repository/layout.js";
import type { TaskVariable } from "../seams/jobs.js";
import type { Secret } from "../seams/values.js";
import type { SigningKey } from "../trust/signing-keys.js";

/** The version of the schema of the settings this writer writes. */
export const AGENT_SETTINGS_VERSION = "1";

/** The shapes of an alert channel the agent posts to. */
export type AgentAlertFormat = "discord" | "slack" | "json";

/** A database the agent tracks, as its settings say. */
export interface AgentDatabaseSettings {
  readonly id: DatabaseId;
  /** The database's name, as the person knows it. */
  readonly name?: string;
  /** The neutral name of the engine. */
  readonly engine: string;
  /** Its host name in the platform's network, and its port. */
  readonly host: string;
  readonly port: number;
  /** The replication user, and its password. */
  readonly account: string;
  readonly password: Secret;
  /** The platform that runs it, and its identifier there. */
  readonly platform?: { readonly name: string; readonly id: string };
  /** Its own schedule, if it differs from the agent's. */
  readonly schedule?: BackupSchedule;
  /** A full backup asked for once per value. */
  readonly fullBackupRequest?: string;
  /** The database is abandoned: the agent releases what it holds in it. */
  readonly abandoned: boolean;
}

/** Every setting of an agent. */
export interface AgentSettingsInput {
  readonly agent: AgentId;
  readonly signingKey: SigningKey;
  readonly masterKey: PublicKey;
  /** The agent's volume; the agent's default when absent. */
  readonly dataPath?: string;
  readonly storage: {
    readonly endpoint: string;
    readonly region: string;
    readonly bucket: string;
    /** Empty, or a folder ending with `/`. */
    readonly prefix: string;
    readonly accessKey: Secret;
    readonly secretKey: Secret;
    readonly pathStyle: boolean;
    readonly tagPlaces: boolean;
    readonly deleteStaleUploads: boolean;
  };
  readonly heartbeatUrl?: Secret;
  readonly alert?: { readonly url: Secret; readonly format: AgentAlertFormat };
  /** The schedule of every database that has none of its own; the agent's default when absent. */
  readonly schedule?: BackupSchedule;
  readonly databases: readonly AgentDatabaseSettings[];
}

const UNITS: readonly (readonly [string, number])[] = [
  ["d", 86_400_000],
  ["h", 3_600_000],
  ["m", 60_000],
  ["s", 1000],
];

/** A duration in milliseconds as the agent reads it: in the largest unit that divides it, such as `7d` or `90s`. */
export function writeDuration(milliseconds: number): string {
  if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0) {
    throw new Error("A duration of the agent's settings is a positive whole number of milliseconds.");
  }
  for (const [unit, size] of UNITS) {
    if (milliseconds % size === 0) {
      return `${String(milliseconds / size)}${unit}`;
    }
  }
  return `${String(milliseconds)}ms`;
}

/** The variable that holds the password of a database: `PITRUS_DATABASE_PASSWORD_<ID>`, hyphens as underscores. */
export function databasePasswordVariable(database: DatabaseId): string {
  return `PITRUS_DATABASE_PASSWORD_${database.toUpperCase().replaceAll("-", "_")}`;
}

function scheduleObject(schedule: BackupSchedule): Record<string, string | number> {
  return {
    fullEvery: writeDuration(schedule.fullEvery),
    ...(schedule.incrementalEvery === undefined ? {} : { incrementalEvery: writeDuration(schedule.incrementalEvery) }),
    ...(schedule.maxLogBytes === undefined ? {} : { maxLogBytes: schedule.maxLogBytes }),
  };
}

/**
 * Writes an agent's settings as its environment variables, secrets as {@link Secret}s, in a fixed order: the
 * databases by identifier, each password after the list.
 *
 * @throws If the prefix is not empty nor a folder, a duration is not a positive whole number of milliseconds, or two
 *   databases share an identifier.
 */
export function agentSettingsVariables(settings: AgentSettingsInput): TaskVariable[] {
  const { storage } = settings;
  if (storage.prefix !== "" && (!storage.prefix.endsWith("/") || storage.prefix.startsWith("/"))) {
    throw new Error("The storage's prefix is empty, or a folder that ends with / and does not start with one.");
  }
  const databases = [...settings.databases].sort((one, other) => (one.id < other.id ? -1 : one.id > other.id ? 1 : 0));
  if (new Set(databases.map((database) => database.id)).size !== databases.length) {
    throw new Error("Two databases of the agent's settings share an identifier.");
  }
  const variables: TaskVariable[] = [
    { name: "PITRUS_AGENT_SETTINGS_VERSION", value: AGENT_SETTINGS_VERSION },
    { name: "PITRUS_AGENT_ID", value: settings.agent },
    { name: "PITRUS_AGENT_SIGNING_KEY", value: settings.signingKey.toText() },
    { name: "PITRUS_MASTER_PUBLIC_KEY", value: settings.masterKey },
    ...(settings.dataPath === undefined ? [] : [{ name: "PITRUS_DATA_PATH", value: settings.dataPath }]),
    { name: "PITRUS_S3_ENDPOINT", value: storage.endpoint },
    { name: "PITRUS_S3_REGION", value: storage.region },
    { name: "PITRUS_S3_BUCKET", value: storage.bucket },
    { name: "PITRUS_S3_PREFIX", value: storage.prefix },
    { name: "PITRUS_S3_ACCESS_KEY", value: storage.accessKey },
    { name: "PITRUS_S3_SECRET_KEY", value: storage.secretKey },
    { name: "PITRUS_S3_PATH_STYLE", value: String(storage.pathStyle) },
    { name: "PITRUS_S3_TAG_PLACES", value: String(storage.tagPlaces) },
    { name: "PITRUS_S3_DELETE_STALE_UPLOADS", value: String(storage.deleteStaleUploads) },
    ...(settings.heartbeatUrl === undefined ? [] : [{ name: "PITRUS_HEARTBEAT_URL", value: settings.heartbeatUrl }]),
    ...(settings.alert === undefined
      ? []
      : [
          { name: "PITRUS_ALERT_URL", value: settings.alert.url },
          { name: "PITRUS_ALERT_FORMAT", value: settings.alert.format },
        ]),
  ];
  const schedule = settings.schedule;
  if (schedule !== undefined) {
    variables.push({ name: "PITRUS_FULL_BACKUP_EVERY", value: writeDuration(schedule.fullEvery) });
    if (schedule.incrementalEvery !== undefined) {
      variables.push({ name: "PITRUS_INCREMENTAL_BACKUP_EVERY", value: writeDuration(schedule.incrementalEvery) });
    }
    if (schedule.maxLogBytes !== undefined) {
      variables.push({ name: "PITRUS_MAX_LOG_BYTES", value: String(schedule.maxLogBytes) });
    }
  }
  const list = databases.map((database) => ({
    id: database.id,
    ...(database.name === undefined ? {} : { name: database.name }),
    engine: database.engine,
    host: database.host,
    port: database.port,
    account: database.account,
    ...(database.platform === undefined
      ? {}
      : { platform: { name: database.platform.name, id: database.platform.id } }),
    ...(database.schedule === undefined ? {} : { schedule: scheduleObject(database.schedule) }),
    ...(database.fullBackupRequest === undefined ? {} : { fullBackupRequest: database.fullBackupRequest }),
    abandoned: database.abandoned,
  }));
  variables.push({ name: "PITRUS_DATABASES", value: JSON.stringify(list) });
  for (const database of databases) {
    variables.push({ name: databasePasswordVariable(database.id), value: database.password });
  }
  return variables;
}
